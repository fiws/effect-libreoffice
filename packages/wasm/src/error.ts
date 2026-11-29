import { Schema } from "effect";

/**
 * Structured error codes for LibreOffice WASM operations.
 *
 * @category errors
 * @since 2.0.0
 */
export const ConversionErrorCode = Schema.Literals([
  "UNKNOWN",
  "INVALID_INPUT",
  "UNSUPPORTED_FORMAT",
  "CORRUPTED_DOCUMENT",
  "PASSWORD_REQUIRED",
  "WASM_NOT_INITIALIZED",
  "CONVERSION_FAILED",
  "LOAD_FAILED",
]);

export type ConversionErrorCode = typeof ConversionErrorCode.Type;

/**
 * Tagged error returned by all LibreOffice WASM operations.
 *
 * @category errors
 * @since 2.0.0
 */
export class LibreOfficeError extends Schema.TaggedError<LibreOfficeError>()(
  "LibreOfficeError",
  {
    code: ConversionErrorCode,
    message: Schema.String,
    details: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Unknown),
  },
) {}

/**
 * Classify a LibreOfficeKit error string into a structured ConversionErrorCode.
 */
export const classifyLokError = (
  message: string,
  fallback: ConversionErrorCode,
): ConversionErrorCode => {
  const lower = message.toLowerCase();
  if (lower.includes("password") || lower.includes("encrypted")) {
    return "PASSWORD_REQUIRED";
  }
  if (
    lower.includes("corrupt") ||
    lower.includes("damaged") ||
    lower.includes("malformed")
  ) {
    return "CORRUPTED_DOCUMENT";
  }
  if (
    lower.includes("unsupported") ||
    lower.includes("unknown filter") ||
    lower.includes("no filter")
  ) {
    return "UNSUPPORTED_FORMAT";
  }
  return fallback;
};
