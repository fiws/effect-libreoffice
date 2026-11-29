import {
  ConversionOptionsSchema,
  ConversionResultSchema,
  DocumentInfoSchema,
  FullQualityPagePreviewSchema,
  FullQualityRenderOptionsSchema,
  InputFormatOptionsSchema,
  InputFormatSchema,
  OutputFormatSchema,
  PagePreviewSchema,
  RenderOptionsSchema,
} from "@effect-libreoffice/wasm/types";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { LibreOfficeError } from "../error.ts";

export {
  ConversionOptionsSchema,
  ConversionResultSchema,
  DocumentInfoSchema,
  FullQualityPagePreviewSchema,
  FullQualityRenderOptionsSchema,
  InputFormatOptionsSchema,
  InputFormatSchema as InputFormat,
  OutputFormatSchema as OutputFormat,
  PagePreviewSchema,
  RenderOptionsSchema,
};

export class ConvertRequest extends Rpc.make("Convert", {
  error: LibreOfficeError,
  success: ConversionResultSchema,
  payload: {
    input: Schema.Uint8Array,
    options: ConversionOptionsSchema,
    filename: Schema.optional(Schema.String),
  },
}) {}

export class GetPageCountRequest extends Rpc.make("GetPageCount", {
  error: LibreOfficeError,
  success: Schema.Number,
  payload: {
    input: Schema.Uint8Array,
    options: InputFormatOptionsSchema,
  },
}) {}

export class GetDocumentInfoRequest extends Rpc.make("GetDocumentInfo", {
  error: LibreOfficeError,
  success: DocumentInfoSchema,
  payload: {
    input: Schema.Uint8Array,
    options: InputFormatOptionsSchema,
  },
}) {}

export class RenderPageRequest extends Rpc.make("RenderPage", {
  error: LibreOfficeError,
  success: PagePreviewSchema,
  payload: {
    input: Schema.Uint8Array,
    options: InputFormatOptionsSchema,
    pageIndex: Schema.Number,
    width: Schema.Number,
    height: Schema.optional(Schema.Number),
  },
}) {}

export class RenderPagePreviewsRequest extends Rpc.make("RenderPagePreviews", {
  error: LibreOfficeError,
  success: Schema.mutable(Schema.Array(PagePreviewSchema)),
  payload: {
    input: Schema.Uint8Array,
    options: InputFormatOptionsSchema,
    renderOptions: Schema.optional(RenderOptionsSchema),
  },
}) {}

export class RenderPageFullQualityRequest extends Rpc.make(
  "RenderPageFullQuality",
  {
    error: LibreOfficeError,
    success: FullQualityPagePreviewSchema,
    payload: {
      input: Schema.Uint8Array,
      options: InputFormatOptionsSchema,
      pageIndex: Schema.Number,
      renderOptions: Schema.optional(FullQualityRenderOptionsSchema),
    },
  },
) {}

export class GetDocumentTextRequest extends Rpc.make("GetDocumentText", {
  error: LibreOfficeError,
  success: Schema.NullOr(Schema.String),
  payload: {
    input: Schema.Uint8Array,
    inputFormat: InputFormatSchema,
  },
}) {}

export class GetPageNamesRequest extends Rpc.make("GetPageNames", {
  error: LibreOfficeError,
  success: Schema.mutable(Schema.Array(Schema.String)),
  payload: {
    input: Schema.Uint8Array,
    inputFormat: InputFormatSchema,
  },
}) {}

export const LibreOfficeRpcs = RpcGroup.make(
  ConvertRequest,
  GetPageCountRequest,
  GetDocumentInfoRequest,
  RenderPageRequest,
  RenderPagePreviewsRequest,
  RenderPageFullQualityRequest,
  GetDocumentTextRequest,
  GetPageNamesRequest,
);
