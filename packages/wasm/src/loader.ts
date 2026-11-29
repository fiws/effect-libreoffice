import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { brotliDecompress } from "node:zlib";
import { Effect } from "effect";
import { LibreOfficeError } from "./error.ts";
import type {
  WasmLoadOptions,
  WasmModule,
  WasmModuleFactory,
} from "./types.ts";

const decompressBrotli = promisify(brotliDecompress);

const defaultArtifactsDir = (): string => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Works from both `src/` (vitest/tsx) and `dist/` (built package)
  return path.resolve(here, "..", "artifacts");
};

const candidateDirs = (explicitDir?: string): ReadonlyArray<string> => {
  const dirs: string[] = [];
  if (explicitDir) dirs.push(path.resolve(explicitDir));
  const envDir = process.env.EFFECT_LIBREOFFICE_WASM_DIR;
  if (envDir) dirs.push(path.resolve(envDir));
  dirs.push(defaultArtifactsDir());
  return dirs;
};

const hasRequiredFiles = (dir: string): boolean => {
  const hasJs = existsSync(path.join(dir, "soffice.js"));
  const hasWasm =
    existsSync(path.join(dir, "soffice.wasm")) ||
    existsSync(path.join(dir, "soffice.wasm.br"));
  const hasData =
    existsSync(path.join(dir, "soffice.data")) ||
    existsSync(path.join(dir, "soffice.data.br"));
  const hasMetadata = existsSync(path.join(dir, "soffice.data.js.metadata"));
  return hasJs && hasWasm && hasData && hasMetadata;
};

/**
 * Synchronous check whether compiled LibreOffice WASM artifacts are available.
 */
export const hasWasmArtifacts = (explicitDir?: string): boolean =>
  candidateDirs(explicitDir).some(hasRequiredFiles);

/**
 * Resolve the directory containing compiled LibreOffice WASM artifacts.
 */
export const resolveWasmDir = (
  explicitDir?: string,
): Effect.Effect<string, LibreOfficeError> =>
  Effect.suspend(() => {
    const dirs = candidateDirs(explicitDir);
    const match = dirs.find(hasRequiredFiles);
    if (match) {
      return Effect.succeed(match);
    }
    return Effect.fail(
      new LibreOfficeError({
        code: "WASM_NOT_INITIALIZED",
        message:
          "LibreOffice WASM artifacts not found. Run `pnpm --filter @effect-libreoffice/wasm fetch:wasm` or `pnpm --filter @effect-libreoffice/wasm build:wasm`, or set EFFECT_LIBREOFFICE_WASM_DIR.",
        details: `Searched: ${dirs.join(", ")}`,
      }),
    );
  });

const readRawOrBrotli = (
  dir: string,
  baseName: string,
): Effect.Effect<Uint8Array, LibreOfficeError> =>
  Effect.tryPromise({
    try: async () => {
      const rawPath = path.join(dir, baseName);
      if (existsSync(rawPath)) {
        const buf = await readFile(rawPath);
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      }
      const brPath = path.join(dir, `${baseName}.br`);
      const compressed = await readFile(brPath);
      const decompressed = await decompressBrotli(compressed);
      return new Uint8Array(
        decompressed.buffer,
        decompressed.byteOffset,
        decompressed.byteLength,
      );
    },
    catch: (cause) =>
      new LibreOfficeError({
        code: "WASM_NOT_INITIALIZED",
        message: `Failed to load WASM artifact ${baseName}`,
        details: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });

const isWasmModuleFactory = (value: unknown): value is WasmModuleFactory =>
  typeof value === "function";

const extractFactory = (mod: unknown): WasmModuleFactory | undefined => {
  if (typeof mod !== "object" || mod === null) return undefined;
  if ("default" in mod && isWasmModuleFactory(mod.default)) {
    return mod.default;
  }
  if (
    "createLibreOfficeModule" in mod &&
    isWasmModuleFactory(mod.createLibreOfficeModule)
  ) {
    return mod.createLibreOfficeModule;
  }
  return undefined;
};

/**
 * Load and instantiate the headless LibreOffice 26.8.3 Emscripten WASM module.
 *
 * Decompresses `.wasm.br` / `.data.br` purely in memory via `node:zlib`, so it
 * works in read-only containers without temporary disk writes, and sets
 * `noInitialRun: true` so LibreOffice's `main()` never races with LOKit init.
 */
export const loadWasmModule = (
  options?: WasmLoadOptions,
): Effect.Effect<WasmModule, LibreOfficeError> =>
  Effect.gen(function* () {
    const dir = yield* resolveWasmDir(options?.wasmDir);

    const [wasmBinary, dataBytes] = yield* Effect.all(
      [
        readRawOrBrotli(dir, "soffice.wasm"),
        readRawOrBrotli(dir, "soffice.data"),
      ],
      { concurrency: "unbounded" },
    );

    const dataArrayBuffer = new ArrayBuffer(dataBytes.byteLength);
    new Uint8Array(dataArrayBuffer).set(dataBytes);

    const jsUrl = pathToFileURL(path.join(dir, "soffice.js")).href;
    const imported: unknown = yield* Effect.tryPromise({
      try: () => import(/* @vite-ignore */ jsUrl),
      catch: (cause) =>
        new LibreOfficeError({
          code: "WASM_NOT_INITIALIZED",
          message: "Failed to import Emscripten loader soffice.js",
          details: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });

    const factory = extractFactory(imported);
    if (!factory) {
      return yield* new LibreOfficeError({
        code: "WASM_NOT_INITIALIZED",
        message:
          "soffice.js did not export a modular createLibreOfficeModule factory",
      });
    }

    return yield* Effect.tryPromise({
      try: () =>
        factory({
          wasmBinary,
          getPreloadedPackage: () => dataArrayBuffer,
          locateFile: (filename) => path.join(dir, filename),
          noInitialRun: true,
          print: options?.onStdout ?? (() => {}),
          printErr: options?.onStderr ?? (() => {}),
        }),
      catch: (cause) =>
        new LibreOfficeError({
          code: "WASM_NOT_INITIALIZED",
          message: "Failed to instantiate LibreOffice WASM module",
          details: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });
  });
