import {
  type ConversionOptions,
  DocumentType,
  type InputFormat,
  type OutputFormat,
  type PageRect,
} from "./types.ts";

export const OUTPUT_MIME_TYPES: Readonly<Record<OutputFormat, string>> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  odt: "application/vnd.oasis.opendocument.text",
  rtf: "application/rtf",
  txt: "text/plain",
  html: "text/html",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  csv: "text/csv",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ppt: "application/vnd.ms-powerpoint",
  odp: "application/vnd.oasis.opendocument.presentation",
  png: "image/png",
  jpg: "image/jpeg",
  svg: "image/svg+xml",
};

const INPUT_FORMAT_SET: ReadonlySet<string> = new Set<InputFormat>([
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

export const isInputFormat = (value: string): value is InputFormat =>
  INPUT_FORMAT_SET.has(value);

export const documentTypeName = (docType: number): string => {
  switch (docType) {
    case DocumentType.TEXT:
      return "text";
    case DocumentType.SPREADSHEET:
      return "spreadsheet";
    case DocumentType.PRESENTATION:
      return "presentation";
    case DocumentType.DRAWING:
      return "drawing";
    default:
      return "other";
  }
};

export const validOutputFormatsForDocumentType = (
  docType: number,
): OutputFormat[] => {
  switch (docType) {
    case DocumentType.TEXT:
      return ["pdf", "docx", "doc", "odt", "rtf", "txt", "html", "png", "jpg"];
    case DocumentType.SPREADSHEET:
      return ["pdf", "xlsx", "xls", "ods", "csv", "html", "png", "jpg"];
    case DocumentType.PRESENTATION:
      return ["pdf", "pptx", "ppt", "odp", "html", "png", "jpg", "svg"];
    case DocumentType.DRAWING:
      return ["pdf", "png", "jpg", "svg", "html"];
    default:
      return ["pdf", "txt", "html", "png", "jpg"];
  }
};

const matchesPrefix = (data: Uint8Array, prefix: ReadonlyArray<number>) => {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (data[i] !== prefix[i]) return false;
  }
  return true;
};

const containsAscii = (haystack: Uint8Array, needle: string): boolean => {
  const target = new TextEncoder().encode(needle);
  if (target.length === 0 || haystack.length < target.length) return false;
  const limit = haystack.length - target.length;
  outer: for (let i = 0; i <= limit; i += 1) {
    for (let j = 0; j < target.length; j += 1) {
      if (haystack[i + j] !== target[j]) continue outer;
    }
    return true;
  }
  return false;
};

/**
 * Pure format detection from optional filename extension and input byte magic headers.
 */
export const detectInputFormat = (
  data: Uint8Array,
  filename?: string,
): InputFormat | undefined => {
  if (filename) {
    const dot = filename.lastIndexOf(".");
    if (dot !== -1) {
      const ext = filename.slice(dot + 1).toLowerCase();
      if (isInputFormat(ext)) {
        return ext;
      }
    }
  }

  // ZIP container: OOXML (docx/xlsx/pptx) or OpenDocument (odt/ods/odp/odg/odf)
  if (matchesPrefix(data, [0x50, 0x4b, 0x03, 0x04])) {
    if (containsAscii(data, "application/vnd.oasis.opendocument.text")) {
      return "odt";
    }
    if (containsAscii(data, "application/vnd.oasis.opendocument.spreadsheet")) {
      return "ods";
    }
    if (
      containsAscii(data, "application/vnd.oasis.opendocument.presentation")
    ) {
      return "odp";
    }
    if (containsAscii(data, "application/vnd.oasis.opendocument.graphics")) {
      return "odg";
    }
    if (containsAscii(data, "application/vnd.oasis.opendocument.formula")) {
      return "odf";
    }
    if (containsAscii(data, "word/")) return "docx";
    if (containsAscii(data, "xl/")) return "xlsx";
    if (containsAscii(data, "ppt/")) return "pptx";
  }

  // Legacy OLE2 Compound Binary File (doc / xls / ppt)
  if (matchesPrefix(data, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    if (containsAscii(data, "WordDocument")) return "doc";
    if (containsAscii(data, "Workbook") || containsAscii(data, "Book")) {
      return "xls";
    }
    if (containsAscii(data, "PowerPoint Document")) return "ppt";
    return "doc";
  }

  // Text-based formats: inspect leading slice
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(data.subarray(0, 512))
    .trimStart();

  if (head.startsWith("{\\rtf")) return "rtf";
  if (/^<!doctype\s+html|^<html[\s>]/i.test(head)) return "html";
  if (head.startsWith("<?xml")) return "xml";

  return "txt";
};

/**
 * Derive an output filename given an optional input filename and target output format.
 */
export const buildOutputFilename = (
  outputFormat: OutputFormat,
  inputFilename?: string,
): string => {
  if (!inputFilename) {
    return `document.${outputFormat}`;
  }
  const dot = inputFilename.lastIndexOf(".");
  const base = dot > 0 ? inputFilename.slice(0, dot) : inputFilename;
  return `${base}.${outputFormat}`;
};

/**
 * Build LibreOfficeKit FilterData JSON string for PDF/A and quality options.
 * Explicit `filterOptions` takes precedence if provided.
 */
export const buildFilterOptions = (
  options: ConversionOptions,
): string | undefined => {
  if (options.filterOptions) {
    return options.filterOptions;
  }

  if (options.outputFormat === "pdf" && options.pdf) {
    const filterData: Record<
      string,
      { readonly type: string; readonly value: string }
    > = {};

    if (options.pdf.pdfaLevel) {
      const levelMap = {
        "PDF/A-1b": "1",
        "PDF/A-2b": "2",
        "PDF/A-3b": "3",
      } as const;
      filterData.SelectPdfVersion = {
        type: "long",
        value: levelMap[options.pdf.pdfaLevel],
      };
    }

    if (options.pdf.quality !== undefined) {
      const clamped = Math.max(
        1,
        Math.min(100, Math.round(options.pdf.quality)),
      );
      filterData.UseLosslessCompression = {
        type: "boolean",
        value: "false",
      };
      filterData.Quality = {
        type: "long",
        value: String(clamped),
      };
    }

    if (Object.keys(filterData).length > 0) {
      return JSON.stringify(filterData);
    }
  }

  return undefined;
};

/**
 * Parse `lok_documentGetPartPageRectangles` output:
 * semicolon-separated `"x, y, width, height"` entries in twips.
 */
export const parsePageRectangles = (raw: string): ReadonlyArray<PageRect> => {
  if (!raw.trim()) return [];
  const rects: PageRect[] = [];
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const nums = trimmed.split(",").map((s) => Number.parseInt(s.trim(), 10));
    if (
      nums.length === 4 &&
      nums.every((n) => Number.isFinite(n)) &&
      nums[2] > 0 &&
      nums[3] > 0
    ) {
      rects.push({
        x: nums[0],
        y: nums[1],
        width: nums[2],
        height: nums[3],
      });
    }
  }
  return rects;
};

/**
 * Swap BGRA pixel buffer to RGBA in place and return the same buffer.
 */
export const swizzleBgraToRgba = (pixels: Uint8Array): Uint8Array => {
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const b = pixels[i];
    pixels[i] = pixels[i + 2];
    pixels[i + 2] = b;
  }
  return pixels;
};
