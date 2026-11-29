import {
  acquireLok,
  convert,
  getDocumentInfo,
  getDocumentText,
  getPageCount,
  getPageNames,
  renderPage,
  renderPageFullQuality,
  renderPagePreviews,
} from "@effect-libreoffice/wasm";
import { Effect, Layer, Option } from "effect";
import { RpcServer } from "effect/rpc";
import { LibreOfficeRpcs } from "./schema.ts";

const handlers = LibreOfficeRpcs.toLayer(
  Effect.gen(function* () {
    const handle = yield* acquireLok();

    return LibreOfficeRpcs.of({
      Convert: (request) =>
        convert(handle, request.input, request.options, request.filename),
      GetPageCount: (request) =>
        getPageCount(handle, request.input, request.options),
      GetDocumentInfo: (request) =>
        getDocumentInfo(handle, request.input, request.options),
      RenderPage: (request) =>
        renderPage(
          handle,
          request.input,
          request.options,
          request.pageIndex,
          request.width,
          request.height,
        ),
      RenderPagePreviews: (request) =>
        renderPagePreviews(
          handle,
          request.input,
          request.options,
          request.renderOptions,
        ),
      RenderPageFullQuality: (request) =>
        renderPageFullQuality(
          handle,
          request.input,
          request.options,
          request.pageIndex,
          request.renderOptions,
        ),
      GetDocumentText: (request) =>
        getDocumentText(handle, request.input, request.inputFormat).pipe(
          Effect.map(Option.getOrNull),
        ),
      GetPageNames: (request) =>
        getPageNames(handle, request.input, request.inputFormat),
    });
  }),
);

export const layerWorker = RpcServer.layer(LibreOfficeRpcs).pipe(
  Layer.provide(handlers),
);
