import { randomUUID } from "node:crypto";
import { Effect, Option, type Scope } from "effect";
import {
  type ConversionErrorCode,
  classifyLokError,
  LibreOfficeError,
} from "./error.ts";
import {
  buildFilterOptions,
  buildOutputFilename,
  detectInputFormat,
  documentTypeName,
  OUTPUT_MIME_TYPES,
  parsePageRectangles,
  swizzleBgraToRgba,
  validOutputFormatsForDocumentType,
} from "./formats.ts";
import { loadWasmModule } from "./loader.ts";
import {
  type ConversionOptions,
  type ConversionResult,
  type DocumentInfo,
  DocumentType,
  type FullQualityPagePreview,
  type FullQualityRenderOptions,
  type InputFormat,
  type InputFormatOptions,
  type LokHandle,
  type PagePreview,
  type PageRect,
  type RenderOptions,
  TileMode,
  type WasmLoadOptions,
  type WasmModule,
} from "./types.ts";

const DEFAULT_INST_DIR = "/instdir/program";
const WORK_DIR = "/tmp/effect-lo";
const TWIPS_PER_INCH = 1440;
const DEFAULT_DPI = 150;
const DEFAULT_PREVIEW_WIDTH = 800;

// ---------------------------------------------------------------------------
// Low-level WASM memory helpers (pure functions, deterministic cleanup)
// ---------------------------------------------------------------------------

const withCString = <A, E>(
  mod: WasmModule,
  value: string,
  fn: (ptr: number) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const byteLength = mod.lengthBytesUTF8(value) + 1;
    const ptr = mod._malloc(byteLength);
    mod.stringToUTF8(value, ptr, byteLength);
    return fn(ptr).pipe(Effect.ensuring(Effect.sync(() => mod._free(ptr))));
  });

const withOptionalCString = <A, E>(
  mod: WasmModule,
  value: string | undefined,
  fn: (ptr: number) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  value === undefined ? fn(0) : withCString(mod, value, fn);

const readAndFreeLokString = (
  handle: LokHandle,
  ptr: number,
): string | undefined => {
  if (ptr === 0) return undefined;
  try {
    return handle.module.UTF8ToString(ptr);
  } finally {
    handle.module._lok_freeError(handle.kitPtr, ptr);
  }
};

const readLastLokError = (handle: LokHandle): string => {
  const errPtr = handle.module._lok_getError(handle.kitPtr);
  return readAndFreeLokString(handle, errPtr) ?? "Unknown LibreOfficeKit error";
};

const failWithLokError = (
  handle: LokHandle,
  fallbackCode: ConversionErrorCode,
  context: string,
): Effect.Effect<never, LibreOfficeError> =>
  Effect.suspend(() => {
    const details = readLastLokError(handle);
    return Effect.fail(
      new LibreOfficeError({
        code: classifyLokError(details, fallbackCode),
        message: `${context}: ${details}`,
        details,
      }),
    );
  });

const ensureWorkDir = (mod: WasmModule): void => {
  if (!mod.FS.analyzePath("/tmp").exists) {
    mod.FS.mkdir("/tmp");
  }
  if (!mod.FS.analyzePath(WORK_DIR).exists) {
    mod.FS.mkdir(WORK_DIR);
  }
};

const safeUnlink = (mod: WasmModule, filePath: string): void => {
  try {
    if (mod.FS.analyzePath(filePath).exists) {
      mod.FS.unlink(filePath);
    }
  } catch {
    // Ignore cleanup errors for already-removed MEMFS files
  }
};

// ---------------------------------------------------------------------------
// Lifecycle: acquire / release a headless LibreOfficeKit instance
// ---------------------------------------------------------------------------

/**
 * Initialize a LibreOfficeKit handle from an already-instantiated `WasmModule`,
 * releasing it automatically when the enclosing Effect `Scope` closes.
 */
export const acquireLokFromModule = (
  module: WasmModule,
  instDir: string = DEFAULT_INST_DIR,
): Effect.Effect<LokHandle, LibreOfficeError, Scope.Scope> =>
  Effect.acquireRelease(
    withCString(module, instDir, (pathPtr) =>
      Effect.suspend(() => {
        const kitPtr = module._lok_init(pathPtr);
        if (kitPtr === 0) {
          return Effect.fail(
            new LibreOfficeError({
              code: "WASM_NOT_INITIALIZED",
              message: `lok_init failed for install path "${instDir}"`,
            }),
          );
        }
        ensureWorkDir(module);
        return Effect.succeed<LokHandle>({ module, kitPtr, instDir });
      }),
    ),
    (handle) =>
      Effect.sync(() => {
        handle.module._lok_destroy(handle.kitPtr);
      }),
  );

/**
 * Load the LibreOffice WASM binary and acquire an initialized `LokHandle`.
 */
export const acquireLok = (
  options?: WasmLoadOptions,
): Effect.Effect<LokHandle, LibreOfficeError, Scope.Scope> =>
  loadWasmModule(options).pipe(
    Effect.flatMap((module) =>
      acquireLokFromModule(module, options?.instDir ?? DEFAULT_INST_DIR),
    ),
  );

// ---------------------------------------------------------------------------
// Document loading & scoped disposal
// ---------------------------------------------------------------------------

interface LoadedDocument {
  readonly docPtr: number;
  readonly inputPath: string;
  readonly inputFormat: InputFormat;
}

const withDocument = <A>(
  handle: LokHandle,
  input: Uint8Array,
  options: {
    readonly inputFormat?: InputFormat;
    readonly password?: string;
    readonly filename?: string;
  },
  fn: (doc: LoadedDocument) => Effect.Effect<A, LibreOfficeError>,
): Effect.Effect<A, LibreOfficeError> =>
  Effect.suspend(() => {
    if (input.byteLength === 0) {
      return Effect.fail(
        new LibreOfficeError({
          code: "INVALID_INPUT",
          message: "Input document buffer is empty",
        }),
      );
    }

    const format =
      options.inputFormat ?? detectInputFormat(input, options.filename);
    if (!format) {
      return Effect.fail(
        new LibreOfficeError({
          code: "UNSUPPORTED_FORMAT",
          message: "Unable to determine input document format",
        }),
      );
    }

    const mod = handle.module;
    ensureWorkDir(mod);
    const id = randomUUID();
    const inputPath = `${WORK_DIR}/in-${id}.${format}`;
    const fileUrl = `file://${inputPath}`;

    return Effect.try({
      try: () => {
        mod.FS.writeFile(inputPath, input);
      },
      catch: (cause) =>
        new LibreOfficeError({
          code: "LOAD_FAILED",
          message: "Failed to write input document into WASM filesystem",
          details: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    }).pipe(
      Effect.flatMap(() =>
        withCString(mod, fileUrl, (urlPtr) =>
          withOptionalCString(mod, options.password, (pwdPtr) =>
            Effect.suspend(() => {
              if (pwdPtr !== 0) {
                mod._lok_setDocumentPassword(handle.kitPtr, urlPtr, pwdPtr);
              }
              const docPtr = mod._lok_documentLoad(handle.kitPtr, urlPtr);
              if (docPtr === 0) {
                return failWithLokError(
                  handle,
                  "LOAD_FAILED",
                  `Failed to load ${format} document`,
                );
              }
              return fn({ docPtr, inputPath, inputFormat: format }).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    mod._lok_documentDestroy(docPtr);
                  }),
                ),
              );
            }),
          ),
        ),
      ),
      Effect.ensuring(Effect.sync(() => safeUnlink(mod, inputPath))),
    );
  });

// ---------------------------------------------------------------------------
// Internal geometry & tile painting helpers
// ---------------------------------------------------------------------------

const getDocumentSizeTwips = (
  mod: WasmModule,
  docPtr: number,
): { readonly width: number; readonly height: number } => {
  const widthPtr = mod._malloc(4);
  const heightPtr = mod._malloc(4);
  try {
    mod.HEAP32[widthPtr >> 2] = 0;
    mod.HEAP32[heightPtr >> 2] = 0;
    mod._lok_documentGetDocumentSize(docPtr, widthPtr, heightPtr);
    return {
      width: mod.HEAP32[widthPtr >> 2] ?? 0,
      height: mod.HEAP32[heightPtr >> 2] ?? 0,
    };
  } finally {
    mod._free(widthPtr);
    mod._free(heightPtr);
  }
};

const getPageRects = (
  handle: LokHandle,
  docPtr: number,
): ReadonlyArray<PageRect> => {
  const raw = readAndFreeLokString(
    handle,
    handle.module._lok_documentGetPartPageRectangles(docPtr),
  );
  return raw ? parsePageRectangles(raw) : [];
};

const resolvePageCount = (
  handle: LokHandle,
  docPtr: number,
  docType: number,
): number => {
  if (docType === DocumentType.TEXT) {
    const rects = getPageRects(handle, docPtr);
    if (rects.length > 0) return rects.length;
  }
  const parts = handle.module._lok_documentGetParts(docPtr);
  return parts > 0 ? parts : 1;
};

const resolvePageBounds = (
  handle: LokHandle,
  docPtr: number,
  docType: number,
  pageIndex: number,
): Effect.Effect<PageRect, LibreOfficeError> =>
  Effect.suspend(() => {
    const pageCount = resolvePageCount(handle, docPtr, docType);
    if (pageIndex < 0 || pageIndex >= pageCount) {
      return Effect.fail(
        new LibreOfficeError({
          code: "INVALID_INPUT",
          message: `Page index ${pageIndex} out of range (document has ${pageCount} pages)`,
        }),
      );
    }

    if (docType === DocumentType.TEXT) {
      const rects = getPageRects(handle, docPtr);
      const rect = rects[pageIndex];
      if (rect) return Effect.succeed(rect);
    } else {
      handle.module._lok_documentSetPart(docPtr, pageIndex);
    }

    const size = getDocumentSizeTwips(handle.module, docPtr);
    if (size.width <= 0 || size.height <= 0) {
      return Effect.fail(
        new LibreOfficeError({
          code: "CONVERSION_FAILED",
          message: `Document reported invalid dimensions (${size.width}x${size.height} twips)`,
        }),
      );
    }

    return Effect.succeed({
      x: 0,
      y: 0,
      width: size.width,
      height: size.height,
    });
  });

const paintRect = (
  handle: LokHandle,
  docPtr: number,
  rect: PageRect,
  canvasWidth: number,
  canvasHeight: number,
): Effect.Effect<Uint8Array, LibreOfficeError> =>
  Effect.suspend(() => {
    if (canvasWidth <= 0 || canvasHeight <= 0) {
      return Effect.fail(
        new LibreOfficeError({
          code: "INVALID_INPUT",
          message: `Invalid render dimensions ${canvasWidth}x${canvasHeight}`,
        }),
      );
    }

    const mod = handle.module;
    const byteLength = canvasWidth * canvasHeight * 4;
    const bufferPtr = mod._malloc(byteLength);

    return Effect.try({
      try: () => {
        mod.HEAPU8.fill(255, bufferPtr, bufferPtr + byteLength);
        mod._lok_documentPaintTile(
          docPtr,
          bufferPtr,
          canvasWidth,
          canvasHeight,
          rect.x,
          rect.y,
          rect.width,
          rect.height,
        );
        const pixels = mod.HEAPU8.slice(bufferPtr, bufferPtr + byteLength);
        if (mod._lok_documentGetTileMode(docPtr) === TileMode.BGRA) {
          swizzleBgraToRgba(pixels);
        }
        return pixels;
      },
      catch: (cause) =>
        new LibreOfficeError({
          code: "CONVERSION_FAILED",
          message: "Failed to render page tile",
          details: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    }).pipe(Effect.ensuring(Effect.sync(() => mod._free(bufferPtr))));
  });

const initializeRendering = (
  mod: WasmModule,
  docPtr: number,
  editMode?: boolean,
): Effect.Effect<void, never> => {
  const args =
    editMode === undefined
      ? undefined
      : JSON.stringify({
          ".uno:ShowTrackedChanges": {
            type: "boolean",
            value: String(editMode),
          },
        });
  return withOptionalCString(mod, args, (argsPtr) =>
    Effect.sync(() => {
      mod._lok_documentInitializeForRendering(docPtr, argsPtr);
    }),
  );
};

// ---------------------------------------------------------------------------
// Public functional LOKit operations
// ---------------------------------------------------------------------------

/**
 * Convert a document buffer to another format using LibreOfficeKit `saveAs`.
 */
export const convert = (
  handle: LokHandle,
  input: Uint8Array,
  options: ConversionOptions,
  filename?: string,
): Effect.Effect<ConversionResult, LibreOfficeError> =>
  Effect.suspend(() => {
    const startedAt = performance.now();
    const mod = handle.module;
    const filterOptions = buildFilterOptions(options);

    return withDocument(
      handle,
      input,
      {
        inputFormat: options.inputFormat,
        password: options.password,
        filename,
      },
      ({ docPtr }) => {
        const outputPath = `${WORK_DIR}/out-${randomUUID()}.${options.outputFormat}`;
        const outputUrl = `file://${outputPath}`;

        return withCString(mod, outputUrl, (urlPtr) =>
          withCString(mod, options.outputFormat, (formatPtr) =>
            withOptionalCString(mod, filterOptions, (filterPtr) =>
              Effect.suspend(() => {
                if (
                  options.image?.pageIndex !== undefined &&
                  options.image.pageIndex > 0
                ) {
                  mod._lok_documentSetPart(docPtr, options.image.pageIndex);
                }

                const ok = mod._lok_documentSaveAs(
                  docPtr,
                  urlPtr,
                  formatPtr,
                  filterPtr,
                );
                if (ok === 0) {
                  return failWithLokError(
                    handle,
                    "CONVERSION_FAILED",
                    `Failed to convert document to ${options.outputFormat}`,
                  );
                }

                return Effect.try({
                  try: () => mod.FS.readFile(outputPath),
                  catch: (cause) =>
                    new LibreOfficeError({
                      code: "CONVERSION_FAILED",
                      message: `Converted output file was not produced for format ${options.outputFormat}`,
                      details:
                        cause instanceof Error ? cause.message : String(cause),
                      cause,
                    }),
                }).pipe(
                  Effect.map((data) => ({
                    data: new Uint8Array(data),
                    mimeType: OUTPUT_MIME_TYPES[options.outputFormat],
                    filename: buildOutputFilename(
                      options.outputFormat,
                      filename,
                    ),
                    duration: performance.now() - startedAt,
                  })),
                );
              }),
            ),
          ),
        ).pipe(Effect.ensuring(Effect.sync(() => safeUnlink(mod, outputPath))));
      },
    );
  });

/**
 * Get the number of pages (Writer), sheets (Calc), or slides (Impress/Draw).
 */
export const getPageCount = (
  handle: LokHandle,
  input: Uint8Array,
  options: InputFormatOptions,
): Effect.Effect<number, LibreOfficeError> =>
  withDocument(handle, input, options, ({ docPtr }) =>
    Effect.sync(() => {
      const docType = handle.module._lok_documentGetDocumentType(docPtr);
      return resolvePageCount(handle, docPtr, docType);
    }),
  );

/**
 * Get document type metadata, valid output formats, and page count.
 */
export const getDocumentInfo = (
  handle: LokHandle,
  input: Uint8Array,
  options: InputFormatOptions,
): Effect.Effect<DocumentInfo, LibreOfficeError> =>
  withDocument(handle, input, options, ({ docPtr }) =>
    Effect.sync(() => {
      const docType = handle.module._lok_documentGetDocumentType(docPtr);
      return {
        documentType: docType,
        documentTypeName: documentTypeName(docType),
        validOutputFormats: validOutputFormatsForDocumentType(docType),
        pageCount: resolvePageCount(handle, docPtr, docType),
      };
    }),
  );

/**
 * Render a single document page as an RGBA `PagePreview`.
 */
export const renderPage = (
  handle: LokHandle,
  input: Uint8Array,
  options: InputFormatOptions,
  pageIndex: number,
  width: number,
  height?: number,
): Effect.Effect<PagePreview, LibreOfficeError> =>
  withDocument(handle, input, options, ({ docPtr }) =>
    Effect.gen(function* () {
      yield* initializeRendering(handle.module, docPtr);
      const docType = handle.module._lok_documentGetDocumentType(docPtr);
      const rect = yield* resolvePageBounds(handle, docPtr, docType, pageIndex);
      const targetWidth = Math.max(1, Math.round(width));
      const targetHeight =
        height !== undefined
          ? Math.max(1, Math.round(height))
          : Math.max(1, Math.round((targetWidth * rect.height) / rect.width));
      const data = yield* paintRect(
        handle,
        docPtr,
        rect,
        targetWidth,
        targetHeight,
      );
      return {
        page: pageIndex,
        data,
        width: targetWidth,
        height: targetHeight,
      };
    }),
  );

/**
 * Render previews for multiple (or all) pages in a single document load.
 */
export const renderPagePreviews = (
  handle: LokHandle,
  input: Uint8Array,
  options: InputFormatOptions,
  renderOptions?: RenderOptions,
): Effect.Effect<PagePreview[], LibreOfficeError> =>
  withDocument(handle, input, options, ({ docPtr }) =>
    Effect.gen(function* () {
      yield* initializeRendering(
        handle.module,
        docPtr,
        renderOptions?.editMode,
      );
      const docType = handle.module._lok_documentGetDocumentType(docPtr);
      const pageCount = resolvePageCount(handle, docPtr, docType);
      const indices =
        renderOptions?.pageIndices ??
        Array.from({ length: pageCount }, (_, i) => i);
      const targetWidth = Math.max(
        1,
        Math.round(renderOptions?.width ?? DEFAULT_PREVIEW_WIDTH),
      );

      const previews: PagePreview[] = [];
      for (const pageIndex of indices) {
        const rect = yield* resolvePageBounds(
          handle,
          docPtr,
          docType,
          pageIndex,
        );
        const targetHeight =
          renderOptions?.height !== undefined
            ? Math.max(1, Math.round(renderOptions.height))
            : Math.max(1, Math.round((targetWidth * rect.height) / rect.width));
        const data = yield* paintRect(
          handle,
          docPtr,
          rect,
          targetWidth,
          targetHeight,
        );
        previews.push({
          page: pageIndex,
          data,
          width: targetWidth,
          height: targetHeight,
        });
      }
      return previews;
    }),
  );

/**
 * Render a single page at native DPI resolution (clamped by optional `maxDimension`).
 */
export const renderPageFullQuality = (
  handle: LokHandle,
  input: Uint8Array,
  options: InputFormatOptions,
  pageIndex: number,
  renderOptions?: FullQualityRenderOptions,
): Effect.Effect<FullQualityPagePreview, LibreOfficeError> =>
  withDocument(handle, input, options, ({ docPtr }) =>
    Effect.gen(function* () {
      yield* initializeRendering(
        handle.module,
        docPtr,
        renderOptions?.editMode,
      );
      const docType = handle.module._lok_documentGetDocumentType(docPtr);
      const rect = yield* resolvePageBounds(handle, docPtr, docType, pageIndex);

      const requestedDpi = Math.max(1, renderOptions?.dpi ?? DEFAULT_DPI);
      let targetWidth = Math.max(
        1,
        Math.round((rect.width / TWIPS_PER_INCH) * requestedDpi),
      );
      let targetHeight = Math.max(
        1,
        Math.round((rect.height / TWIPS_PER_INCH) * requestedDpi),
      );
      let effectiveDpi = requestedDpi;

      const maxDim = renderOptions?.maxDimension;
      if (maxDim !== undefined && maxDim > 0) {
        const largest = Math.max(targetWidth, targetHeight);
        if (largest > maxDim) {
          const scale = maxDim / largest;
          targetWidth = Math.max(1, Math.round(targetWidth * scale));
          targetHeight = Math.max(1, Math.round(targetHeight * scale));
          effectiveDpi = requestedDpi * scale;
        }
      }

      const data = yield* paintRect(
        handle,
        docPtr,
        rect,
        targetWidth,
        targetHeight,
      );
      return {
        page: pageIndex,
        data,
        width: targetWidth,
        height: targetHeight,
        dpi: effectiveDpi,
      };
    }),
  );

/**
 * Extract plain text content from a document.
 * Uses `.uno:SelectAll` + `lok_documentGetTextSelection`, falling back to a
 * `txt` export via `saveAs` so all formats (including plain text) work reliably.
 */
export const getDocumentText = (
  handle: LokHandle,
  input: Uint8Array,
  inputFormat: InputFormat,
): Effect.Effect<Option.Option<string>, LibreOfficeError> =>
  withDocument(handle, input, { inputFormat }, ({ docPtr }) =>
    Effect.gen(function* () {
      const mod = handle.module;

      // 1. Try LOKit selection extraction first
      const selected = yield* withCString(mod, ".uno:SelectAll", (cmdPtr) =>
        withCString(mod, "text/plain;charset=utf-8", (mimePtr) =>
          Effect.sync(() => {
            mod._lok_documentPostUnoCommand(docPtr, cmdPtr, 0);
            const textPtr = mod._lok_documentGetTextSelection(docPtr, mimePtr);
            mod._lok_documentResetSelection(docPtr);
            return readAndFreeLokString(handle, textPtr);
          }),
        ),
      );

      if (selected !== undefined && selected.length > 0) {
        return Option.some(selected);
      }

      // 2. Fallback: export document as UTF-8 text via saveAs
      const outputPath = `${WORK_DIR}/txt-${randomUUID()}.txt`;
      const outputUrl = `file://${outputPath}`;

      return yield* withCString(mod, outputUrl, (urlPtr) =>
        withCString(mod, "txt", (fmtPtr) =>
          Effect.sync(() => {
            const ok = mod._lok_documentSaveAs(docPtr, urlPtr, fmtPtr, 0);
            if (ok === 0) return Option.none<string>();
            try {
              const bytes = mod.FS.readFile(outputPath);
              const decoded = new TextDecoder("utf-8").decode(bytes);
              return decoded.length > 0 ? Option.some(decoded) : Option.none();
            } catch {
              return Option.none<string>();
            }
          }),
        ),
      ).pipe(Effect.ensuring(Effect.sync(() => safeUnlink(mod, outputPath))));
    }),
  );

/**
 * Get page, sheet, or slide names for every part of a document.
 */
export const getPageNames = (
  handle: LokHandle,
  input: Uint8Array,
  inputFormat: InputFormat,
): Effect.Effect<string[], LibreOfficeError> =>
  withDocument(handle, input, { inputFormat }, ({ docPtr }) =>
    Effect.sync(() => {
      const docType = handle.module._lok_documentGetDocumentType(docPtr);
      const count = resolvePageCount(handle, docPtr, docType);
      const names: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const namePtr = handle.module._lok_documentGetPartName(docPtr, i);
        const raw = readAndFreeLokString(handle, namePtr);
        names.push(raw && raw.length > 0 ? raw : `Page ${i + 1}`);
      }
      return names;
    }),
  );

/**
 * Read the LibreOffice version JSON string from an initialized `LokHandle`.
 */
export const getVersionInfo = (handle: LokHandle): Option.Option<string> =>
  Option.fromNullishOr(
    readAndFreeLokString(
      handle,
      handle.module._lok_getVersionInfo(handle.kitPtr),
    ),
  );
