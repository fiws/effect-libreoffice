import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { classifyLokError, LibreOfficeError } from "./error.ts";
import {
  buildFilterOptions,
  buildOutputFilename,
  detectInputFormat,
  parsePageRectangles,
  swizzleBgraToRgba,
} from "./formats.ts";
import {
  acquireLokFromModule,
  convert,
  getDocumentInfo,
  getDocumentText,
  getPageCount,
  getPageNames,
  getVersionInfo,
  renderPage,
  renderPageFullQuality,
  renderPagePreviews,
} from "./lok.ts";
import { DocumentType, TileMode, type WasmModule } from "./types.ts";

interface MockState {
  readonly files: Map<string, Uint8Array>;
  readonly allocations: Set<number>;
  readonly calls: string[];
  lastSaveFilter: string | undefined;
  lastPassword: string | undefined;
  tileMode: number;
  docType: number;
  selectionText: string | undefined;
  failLoadError: string | undefined;
}

const createMockWasmModule = (): {
  readonly module: WasmModule;
  readonly state: MockState;
} => {
  const heap = new ArrayBuffer(1024 * 1024);
  const heapU8 = new Uint8Array(heap);
  const heap32 = new Int32Array(heap);
  const heapU32 = new Uint32Array(heap);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  let nextPtr = 64;
  const allocations = new Set<number>();
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(["/"]);
  const calls: string[] = [];

  const state: MockState = {
    files,
    allocations,
    calls,
    lastSaveFilter: undefined,
    lastPassword: undefined,
    tileMode: TileMode.BGRA,
    docType: DocumentType.TEXT,
    selectionText: "Hello PDF",
    failLoadError: undefined,
  };

  const alloc = (bytes: number): number => {
    const aligned = (bytes + 7) & ~7;
    const ptr = nextPtr;
    nextPtr += Math.max(8, aligned);
    allocations.add(ptr);
    return ptr;
  };

  const free = (ptr: number): void => {
    if (ptr !== 0) {
      allocations.delete(ptr);
    }
  };

  const writeCString = (str: string): number => {
    const encoded = encoder.encode(str);
    const ptr = alloc(encoded.byteLength + 1);
    heapU8.set(encoded, ptr);
    heapU8[ptr + encoded.byteLength] = 0;
    return ptr;
  };

  const readCString = (ptr: number): string => {
    if (ptr === 0) return "";
    let end = ptr;
    while (end < heapU8.length && heapU8[end] !== 0) {
      end += 1;
    }
    return decoder.decode(heapU8.subarray(ptr, end));
  };

  const module: WasmModule = {
    FS: {
      mkdir: (p) => {
        dirs.add(p);
      },
      analyzePath: (p) => ({
        exists: dirs.has(p) || files.has(p),
      }),
      writeFile: (p, data) => {
        files.set(p, new Uint8Array(data));
      },
      readFile: (p) => {
        const data = files.get(p);
        if (!data) throw new Error(`ENOENT: ${p}`);
        return data;
      },
      unlink: (p) => {
        files.delete(p);
      },
    },
    HEAPU8: heapU8,
    HEAP32: heap32,
    HEAPU32: heapU32,
    UTF8ToString: readCString,
    stringToUTF8: (str, outPtr, maxBytes) => {
      const encoded = encoder.encode(str);
      const len = Math.min(encoded.byteLength, Math.max(0, maxBytes - 1));
      heapU8.set(encoded.subarray(0, len), outPtr);
      heapU8[outPtr + len] = 0;
    },
    lengthBytesUTF8: (str) => encoder.encode(str).byteLength,
    _malloc: alloc,
    _free: free,
    _lok_init: (pathPtr) => {
      calls.push(`init:${readCString(pathPtr)}`);
      return 1001;
    },
    _lok_destroy: (kitPtr) => {
      calls.push(`destroy:${kitPtr}`);
    },
    _lok_getError: () =>
      state.failLoadError ? writeCString(state.failLoadError) : 0,
    _lok_freeError: (_kitPtr, errPtr) => free(errPtr),
    _lok_getVersionInfo: () => writeCString('{"ProductVersion":"26.8.3"}'),
    _lok_setDocumentPassword: (_kitPtr, _urlPtr, pwdPtr) => {
      state.lastPassword = readCString(pwdPtr);
    },
    _lok_documentLoad: (_kitPtr, urlPtr) => {
      calls.push(`load:${readCString(urlPtr)}`);
      if (state.failLoadError) return 0;
      return 2001;
    },
    _lok_documentLoadWithOptions: (_kitPtr, urlPtr) => {
      calls.push(`loadOpts:${readCString(urlPtr)}`);
      if (state.failLoadError) return 0;
      return 2001;
    },
    _lok_documentDestroy: (docPtr) => {
      calls.push(`docDestroy:${docPtr}`);
    },
    _lok_documentSaveAs: (_docPtr, urlPtr, formatPtr, filterPtr) => {
      const url = readCString(urlPtr);
      const format = readCString(formatPtr);
      state.lastSaveFilter = filterPtr ? readCString(filterPtr) : undefined;
      const filePath = url.replace(/^file:\/\//, "");
      if (format === "pdf") {
        files.set(filePath, encoder.encode("%PDF-1.7\n%mock\n"));
      } else if (format === "txt") {
        files.set(filePath, encoder.encode("Fallback extracted text"));
      } else {
        files.set(filePath, encoder.encode(`mock:${format}`));
      }
      return 1;
    },
    _lok_documentGetDocumentType: () => state.docType,
    _lok_documentGetParts: () => 2,
    _lok_documentGetPart: () => 0,
    _lok_documentSetPart: (_docPtr, part) => {
      calls.push(`setPart:${part}`);
    },
    _lok_documentGetPartName: (_docPtr, part) =>
      state.docType === DocumentType.SPREADSHEET
        ? writeCString(`Sheet${part + 1}`)
        : writeCString(""),
    _lok_documentGetPartPageRectangles: () =>
      writeCString("0, 0, 12240, 15840; 0, 16124, 12240, 15840"),
    _lok_documentGetDocumentSize: (_docPtr, wPtr, hPtr) => {
      heap32[wPtr >> 2] = 12240;
      heap32[hPtr >> 2] = 15840;
    },
    _lok_documentInitializeForRendering: () => {
      calls.push("initRender");
    },
    _lok_documentGetTileMode: () => state.tileMode,
    _lok_documentPaintTile: (_docPtr, bufPtr, cw, ch) => {
      // Paint deterministic BGRA pattern: B=10, G=20, R=30, A=255
      for (let i = 0; i < cw * ch; i += 1) {
        const offset = bufPtr + i * 4;
        heapU8[offset] = 10;
        heapU8[offset + 1] = 20;
        heapU8[offset + 2] = 30;
        heapU8[offset + 3] = 255;
      }
    },
    _lok_documentPostUnoCommand: (_docPtr, cmdPtr) => {
      calls.push(`uno:${readCString(cmdPtr)}`);
    },
    _lok_documentGetTextSelection: () =>
      state.selectionText !== undefined ? writeCString(state.selectionText) : 0,
    _lok_documentResetSelection: () => {
      calls.push("resetSelection");
    },
  };

  return { module, state };
};

describe("@effect-libreoffice/wasm pure utilities", () => {
  it("detects formats from filename and magic bytes", () => {
    const encoder = new TextEncoder();
    assert.strictEqual(
      detectInputFormat(encoder.encode("hello"), "report.docx"),
      "docx",
    );
    assert.strictEqual(
      detectInputFormat(encoder.encode("{\\rtf1\\ansi Hello}")),
      "rtf",
    );
    assert.strictEqual(
      detectInputFormat(encoder.encode("<!DOCTYPE html><html></html>")),
      "html",
    );
    assert.strictEqual(
      detectInputFormat(encoder.encode('<?xml version="1.0"?>')),
      "xml",
    );
    assert.strictEqual(detectInputFormat(encoder.encode("plain text")), "txt");

    // Synthetic OOXML DOCX ZIP header containing "word/"
    const docxBytes = new Uint8Array([
      0x50,
      0x4b,
      0x03,
      0x04,
      ...encoder.encode("word/document.xml"),
    ]);
    assert.strictEqual(detectInputFormat(docxBytes), "docx");
  });

  it("builds PDF/A and quality FilterData JSON", () => {
    const raw = buildFilterOptions({
      outputFormat: "pdf",
      pdf: { pdfaLevel: "PDF/A-2b", quality: 85 },
    });
    assert.isDefined(raw);
    const parsed = JSON.parse(raw ?? "{}");
    assert.deepStrictEqual(parsed, {
      SelectPdfVersion: { type: "long", value: "2" },
      UseLosslessCompression: { type: "boolean", value: "false" },
      Quality: { type: "long", value: "85" },
    });
  });

  it("builds output filenames cleanly", () => {
    assert.strictEqual(
      buildOutputFilename("pdf", "invoice.docx"),
      "invoice.pdf",
    );
    assert.strictEqual(buildOutputFilename("png"), "document.png");
  });

  it("parses page rectangles and swizzles BGRA to RGBA", () => {
    assert.deepStrictEqual(
      parsePageRectangles("0, 0, 12240, 15840; 0, 16124, 12240, 15840"),
      [
        { x: 0, y: 0, width: 12240, height: 15840 },
        { x: 0, y: 16124, width: 12240, height: 15840 },
      ],
    );

    const pixels = new Uint8Array([10, 20, 30, 255, 1, 2, 3, 128]);
    swizzleBgraToRgba(pixels);
    assert.deepStrictEqual(Array.from(pixels), [30, 20, 10, 255, 3, 2, 1, 128]);
  });

  it("classifies LOKit error strings", () => {
    assert.strictEqual(
      classifyLokError("Document is password protected", "LOAD_FAILED"),
      "PASSWORD_REQUIRED",
    );
    assert.strictEqual(
      classifyLokError("File is corrupted", "LOAD_FAILED"),
      "CORRUPTED_DOCUMENT",
    );
    assert.strictEqual(
      classifyLokError("No filter found", "CONVERSION_FAILED"),
      "UNSUPPORTED_FORMAT",
    );
  });
});

describe("@effect-libreoffice/wasm functional LOKit operations", () => {
  const sampleInput = new TextEncoder().encode("Hello PDF");

  it.effect(
    "converts documents and releases all WASM memory & temp files",
    () =>
      Effect.gen(function* () {
        const { module, state } = createMockWasmModule();
        const handle = yield* acquireLokFromModule(module);

        const version = getVersionInfo(handle);
        assert.isTrue(Option.isSome(version));
        assert.include(
          Option.getOrElse(version, () => ""),
          "26.8.3",
        );

        const result = yield* convert(
          handle,
          sampleInput,
          {
            inputFormat: "txt",
            outputFormat: "pdf",
            pdf: { pdfaLevel: "PDF/A-1b" },
          },
          "hello.txt",
        );

        assert.strictEqual(result.mimeType, "application/pdf");
        assert.strictEqual(result.filename, "hello.pdf");
        assert.strictEqual(
          new TextDecoder().decode(result.data.slice(0, 4)),
          "%PDF",
        );
        assert.include(state.lastSaveFilter ?? "", '"SelectPdfVersion"');
        assert.strictEqual(state.allocations.size, 0);
        assert.strictEqual(state.files.size, 0);
      }),
  );

  it.effect("queries page count, document info, and page names", () =>
    Effect.gen(function* () {
      const { module, state } = createMockWasmModule();
      const handle = yield* acquireLokFromModule(module);

      const count = yield* getPageCount(handle, sampleInput, {
        inputFormat: "txt",
      });
      assert.strictEqual(count, 2);

      const info = yield* getDocumentInfo(handle, sampleInput, {
        inputFormat: "txt",
      });
      assert.strictEqual(info.documentType, DocumentType.TEXT);
      assert.strictEqual(info.documentTypeName, "text");
      assert.strictEqual(info.pageCount, 2);
      assert.include(info.validOutputFormats, "pdf");

      const writerNames = yield* getPageNames(handle, sampleInput, "txt");
      assert.deepStrictEqual(writerNames, ["Page 1", "Page 2"]);

      state.docType = DocumentType.SPREADSHEET;
      const sheetNames = yield* getPageNames(handle, sampleInput, "xlsx");
      assert.deepStrictEqual(sheetNames, ["Sheet1", "Sheet2"]);
      assert.strictEqual(state.allocations.size, 0);
    }),
  );

  it.effect(
    "renders pages, previews, and full quality with BGRA->RGBA swizzle",
    () =>
      Effect.gen(function* () {
        const { module, state } = createMockWasmModule();
        const handle = yield* acquireLokFromModule(module);

        const page = yield* renderPage(
          handle,
          sampleInput,
          { inputFormat: "txt" },
          0,
          32,
        );
        assert.strictEqual(page.page, 0);
        assert.strictEqual(page.width, 32);
        assert.isAbove(page.height, 0);
        assert.strictEqual(page.data.length, page.width * page.height * 4);
        // BGRA (10,20,30,255) swizzled to RGBA (30,20,10,255)
        assert.deepStrictEqual(
          Array.from(page.data.slice(0, 4)),
          [30, 20, 10, 255],
        );

        const previews = yield* renderPagePreviews(
          handle,
          sampleInput,
          { inputFormat: "txt" },
          { width: 16 },
        );
        assert.strictEqual(previews.length, 2);
        assert.strictEqual(previews[0]?.width, 16);

        const fq = yield* renderPageFullQuality(
          handle,
          sampleInput,
          { inputFormat: "txt" },
          0,
          { dpi: 150, maxDimension: 128 },
        );
        assert.isAtMost(fq.width, 128);
        assert.isAtMost(fq.height, 128);
        assert.isAbove(fq.dpi, 0);
        assert.strictEqual(state.allocations.size, 0);
      }),
  );

  it.effect("extracts text via selection and falls back to txt export", () =>
    Effect.gen(function* () {
      const { module, state } = createMockWasmModule();
      const handle = yield* acquireLokFromModule(module);

      const primary = yield* getDocumentText(handle, sampleInput, "txt");
      assert.isTrue(Option.isSome(primary));
      assert.strictEqual(
        Option.getOrElse(primary, () => ""),
        "Hello PDF",
      );

      state.selectionText = undefined;
      const fallback = yield* getDocumentText(handle, sampleInput, "txt");
      assert.isTrue(Option.isSome(fallback));
      assert.strictEqual(
        Option.getOrElse(fallback, () => ""),
        "Fallback extracted text",
      );
      assert.strictEqual(state.allocations.size, 0);
      assert.strictEqual(state.files.size, 0);
    }),
  );

  it.effect("maps LOKit load failures into structured LibreOfficeError", () =>
    Effect.gen(function* () {
      const { module, state } = createMockWasmModule();
      state.failLoadError = "Document is password protected";
      const handle = yield* acquireLokFromModule(module);

      const exit = yield* Effect.exit(
        convert(handle, sampleInput, {
          inputFormat: "docx",
          outputFormat: "pdf",
        }),
      );

      assert.strictEqual(exit._tag, "Failure");
      if (exit._tag === "Failure") {
        const failure = Option.getOrUndefined(
          exit.cause.reasons.find((r) => r._tag === "Fail")
            ? Option.some(
                exit.cause.reasons.find((r) => r._tag === "Fail")?.error,
              )
            : Option.none(),
        );
        assert.instanceOf(failure, LibreOfficeError);
        if (failure instanceof LibreOfficeError) {
          assert.strictEqual(failure.code, "PASSWORD_REQUIRED");
        }
      }
      assert.strictEqual(state.allocations.size, 0);
      assert.strictEqual(state.files.size, 0);
    }),
  );
});
