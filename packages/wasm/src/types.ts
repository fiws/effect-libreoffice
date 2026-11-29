import { Schema } from "effect";

/**
 * Supported input formats in the minimal headless LibreOffice 26.8.3 WASM build
 * (`writer`, `calc`, `impress`; excludes PDFium/Poppler PDF-input and WriterPerfect).
 */
export const InputFormatSchema = Schema.Literals([
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "odp",
  "odg",
  "odf",
  "rtf",
  "txt",
  "html",
  "htm",
  "csv",
  "xml",
]);

export type InputFormat = typeof InputFormatSchema.Type;

/**
 * Supported output formats for conversion.
 */
export const OutputFormatSchema = Schema.Literals([
  "pdf",
  "docx",
  "doc",
  "odt",
  "rtf",
  "txt",
  "html",
  "xlsx",
  "xls",
  "ods",
  "csv",
  "pptx",
  "ppt",
  "odp",
  "png",
  "jpg",
  "svg",
]);

export type OutputFormat = typeof OutputFormatSchema.Type;

/**
 * LibreOfficeKit document types (`LibreOfficeKitDocumentType` in LibreOfficeKitEnums.h).
 */
export const DocumentType = {
  TEXT: 0,
  SPREADSHEET: 1,
  PRESENTATION: 2,
  DRAWING: 3,
  OTHER: 4,
} as const;

export type DocumentTypeValue =
  (typeof DocumentType)[keyof typeof DocumentType];

/**
 * LibreOfficeKit tile pixel layout (`LibreOfficeKitTileMode` in LibreOfficeKitEnums.h).
 */
export const TileMode = {
  RGBA: 0,
  BGRA: 1,
} as const;

export const PdfALevelSchema = Schema.Literals([
  "PDF/A-1b",
  "PDF/A-2b",
  "PDF/A-3b",
]);

export type PdfALevel = typeof PdfALevelSchema.Type;

export const PdfOptionsSchema = Schema.Struct({
  pdfaLevel: Schema.optional(PdfALevelSchema),
  quality: Schema.optional(Schema.Number),
});

export type PdfOptions = typeof PdfOptionsSchema.Type;

export const ImageOptionsSchema = Schema.Struct({
  pageIndex: Schema.optional(Schema.Number),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  dpi: Schema.optional(Schema.Number),
});

export type ImageOptions = typeof ImageOptionsSchema.Type;

export const ConversionOptionsSchema = Schema.Struct({
  inputFormat: Schema.optional(InputFormatSchema),
  outputFormat: OutputFormatSchema,
  filterOptions: Schema.optional(Schema.String),
  password: Schema.optional(Schema.String),
  pdf: Schema.optional(PdfOptionsSchema),
  image: Schema.optional(ImageOptionsSchema),
});

export type ConversionOptions = typeof ConversionOptionsSchema.Type;

export const ConversionResultSchema = Schema.Struct({
  data: Schema.Uint8Array,
  mimeType: Schema.String,
  filename: Schema.String,
  duration: Schema.Number,
});

export type ConversionResult = typeof ConversionResultSchema.Type;

export const InputFormatOptionsSchema = Schema.Struct({
  inputFormat: Schema.optional(InputFormatSchema),
  password: Schema.optional(Schema.String),
});

export type InputFormatOptions = typeof InputFormatOptionsSchema.Type;

export const DocumentInfoSchema = Schema.Struct({
  documentType: Schema.Number,
  documentTypeName: Schema.String,
  validOutputFormats: Schema.mutable(Schema.Array(OutputFormatSchema)),
  pageCount: Schema.Number,
});

export type DocumentInfo = typeof DocumentInfoSchema.Type;

export const PagePreviewSchema = Schema.Struct({
  page: Schema.Number,
  data: Schema.Uint8Array,
  width: Schema.Number,
  height: Schema.Number,
});

export type PagePreview = typeof PagePreviewSchema.Type;

export const RenderOptionsSchema = Schema.Struct({
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  pageIndices: Schema.optional(
    Schema.Array(Schema.Number).pipe(Schema.mutable),
  ),
  editMode: Schema.optional(Schema.Boolean),
});

export type RenderOptions = typeof RenderOptionsSchema.Type;

export const FullQualityRenderOptionsSchema = Schema.Struct({
  dpi: Schema.optional(Schema.Number),
  maxDimension: Schema.optional(Schema.Number),
  editMode: Schema.optional(Schema.Boolean),
});

export type FullQualityRenderOptions =
  typeof FullQualityRenderOptionsSchema.Type;

export const FullQualityPagePreviewSchema = PagePreviewSchema.pipe(
  Schema.fieldsAssign({ dpi: Schema.Number }),
);

export type FullQualityPagePreview = typeof FullQualityPagePreviewSchema.Type;

/**
 * Rectangle in twips (1440 twips = 1 inch) returned by LOKit.
 */
export interface PageRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Minimal typed Emscripten virtual filesystem subset used by the LOKit layer.
 */
export interface EmscriptenFS {
  readonly mkdir: (path: string) => void;
  readonly analyzePath: (path: string) => { readonly exists: boolean };
  readonly writeFile: (path: string, data: Uint8Array) => void;
  readonly readFile: (path: string) => Uint8Array;
  readonly unlink: (path: string) => void;
}

/**
 * Strictly typed interface for our compiled LibreOffice 26.8.3 Emscripten module.
 * Exposes only the C LOKit shims and minimal runtime helpers (zero Embind).
 */
export interface WasmModule {
  readonly FS: EmscriptenFS;
  readonly HEAPU8: Uint8Array;
  readonly HEAP32: Int32Array;
  readonly HEAPU32: Uint32Array;
  readonly UTF8ToString: (ptr: number) => string;
  readonly stringToUTF8: (
    str: string,
    outPtr: number,
    maxBytes: number,
  ) => void;
  readonly lengthBytesUTF8: (str: string) => number;
  readonly _malloc: (bytes: number) => number;
  readonly _free: (ptr: number) => void;
  readonly _lok_init: (installPathPtr: number) => number;
  readonly _lok_destroy: (kitPtr: number) => void;
  readonly _lok_getError: (kitPtr: number) => number;
  readonly _lok_freeError: (kitPtr: number, errorPtr: number) => void;
  readonly _lok_getVersionInfo: (kitPtr: number) => number;
  readonly _lok_setDocumentPassword: (
    kitPtr: number,
    urlPtr: number,
    passwordPtr: number,
  ) => void;
  readonly _lok_documentLoad: (kitPtr: number, urlPtr: number) => number;
  readonly _lok_documentLoadWithOptions: (
    kitPtr: number,
    urlPtr: number,
    optionsPtr: number,
  ) => number;
  readonly _lok_documentDestroy: (docPtr: number) => void;
  readonly _lok_documentSaveAs: (
    docPtr: number,
    urlPtr: number,
    formatPtr: number,
    filterOptionsPtr: number,
  ) => number;
  readonly _lok_documentGetDocumentType: (docPtr: number) => number;
  readonly _lok_documentGetParts: (docPtr: number) => number;
  readonly _lok_documentGetPart: (docPtr: number) => number;
  readonly _lok_documentSetPart: (docPtr: number, part: number) => void;
  readonly _lok_documentGetPartName: (docPtr: number, part: number) => number;
  readonly _lok_documentGetPartPageRectangles: (docPtr: number) => number;
  readonly _lok_documentGetDocumentSize: (
    docPtr: number,
    widthPtr: number,
    heightPtr: number,
  ) => void;
  readonly _lok_documentInitializeForRendering: (
    docPtr: number,
    argumentsPtr: number,
  ) => void;
  readonly _lok_documentGetTileMode: (docPtr: number) => number;
  readonly _lok_documentPaintTile: (
    docPtr: number,
    bufferPtr: number,
    canvasWidth: number,
    canvasHeight: number,
    tilePosX: number,
    tilePosY: number,
    tileWidth: number,
    tileHeight: number,
  ) => void;
  readonly _lok_documentPostUnoCommand: (
    docPtr: number,
    commandPtr: number,
    argumentsPtr: number,
  ) => void;
  readonly _lok_documentGetTextSelection: (
    docPtr: number,
    mimeTypePtr: number,
  ) => number;
  readonly _lok_documentResetSelection: (docPtr: number) => void;
}

/**
 * Emscripten modular factory options passed to `createLibreOfficeModule`.
 */
export interface EmscriptenModuleConfig {
  readonly wasmBinary?: Uint8Array;
  readonly getPreloadedPackage?: (
    remotePackageName: string,
    remotePackageSize: number,
  ) => ArrayBuffer;
  readonly locateFile?: (filename: string, prefix: string) => string;
  readonly noInitialRun?: boolean;
  readonly print?: (text: string) => void;
  readonly printErr?: (text: string) => void;
}

export type WasmModuleFactory = (
  config?: EmscriptenModuleConfig,
) => Promise<WasmModule>;

/**
 * Options for loading the LibreOffice WASM runtime.
 */
export interface WasmLoadOptions {
  /**
   * Explicit directory containing `soffice.js`, `soffice.wasm(.br)`,
   * `soffice.data(.br)`, and `soffice.data.js.metadata`.
   * Falls back to `EFFECT_LIBREOFFICE_WASM_DIR` and then the package `artifacts/` dir.
   */
  readonly wasmDir?: string;
  /**
   * LibreOffice installation directory inside MEMFS. Defaults to `/instdir/program`.
   */
  readonly instDir?: string;
  /**
   * Optional stdout logger callback from the Emscripten runtime.
   */
  readonly onStdout?: (line: string) => void;
  /**
   * Optional stderr logger callback from the Emscripten runtime.
   */
  readonly onStderr?: (line: string) => void;
}

/**
 * Immutable handle to an initialized headless LibreOfficeKit WASM instance.
 */
export interface LokHandle {
  readonly module: WasmModule;
  readonly kitPtr: number;
  readonly instDir: string;
}

/**
 * Metadata emitted alongside packaged WASM artifacts (`manifest.json`).
 */
export interface WasmManifest {
  readonly schemaVersion: number;
  readonly libreofficeTag: string;
  readonly libreofficeCommit: string;
  readonly emscriptenVersion: string;
  readonly builtAt: string;
  readonly modules: ReadonlyArray<string>;
  readonly compressedTotalBytes: number;
  readonly uncompressedTotalBytes: number;
}
