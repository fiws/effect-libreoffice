# @effect-libreoffice/wasm

Minimal, headless **LibreOffice 26.8.3** WebAssembly build pipeline and pure functional Effect-based LibreOfficeKit (LOKit) runtime bindings for `effect-libreoffice`.

## Design Highlights

- **Latest LibreOffice (`libreoffice-26.8.3.1`)** built with **Emscripten `4.0.10`** and native WASM exceptions (`-fwasm-exceptions`).
- **Smallest & fastest possible headless conversion build**:
  - Modules limited to `writer`, `calc`, and `impress` (Office + OpenDocument + PDF/PNG/JPG/SVG export).
  - Drops GUI toolkits, `unoembind` (Embind C++ bindings), `PDFium`/`Poppler`, `WriterPerfect`/DLP filters, Hunspell/Hyphen/Mythes, Curl, NSS, Java, and ICU UI locale display names.
  - Compiles with `-Oz`, `-s ASSERTIONS=0`, dynamic memory growth (`256 MiB` initial → `2 GiB` max), and strips `.ui` dialogs, icon themes, splash assets, and redundant fonts from `soffice.data`.
  - Brotli-compresses (`quality=11`) `soffice.wasm` and `soffice.data` and decompresses them **in memory** via Node's native `node:zlib`, so read-only containers (e.g., distroless) work without disk writes.
- **Deadlock-free headless LOKit**:
  - Links with `-s INVOKE_RUN=0`, `-s MODULARIZE=1 -s EXPORT_ES6=1`, `-s PTHREAD_POOL_SIZE=8`, and enables Emscripten unipoll mode in `desktop/source/lib/init.cxx`, eliminating `main()` vs. `lok_init()` pthread deadlocks.
- **Zero OOP classes**:
  - Exposes pure functional Effect operations (`acquireLok`, `convert`, `getPageCount`, `getDocumentInfo`, `renderPage`, `renderPagePreviews`, `renderPageFullQuality`, `getDocumentText`, `getPageNames`) with deterministic `Scope` / `Effect.ensuring` cleanup.
- **Binary-free git & MPL-2.0 compliant**:
  - Compiled WASM binaries are kept out of git and distributed via GitHub Releases / npm alongside the pinned LibreOffice tag (`build/versions.env`), patches (`build/patches/`), and build scripts.

## Building the WASM Artifacts

Building LibreOffice from source to WebAssembly works best on a machine with **8–32 CPU cores** and **16–32 GiB RAM** (30–90 minutes with ccache):

```bash
# Using Docker (recommended — reproducible Ubuntu 24.04 + Emscripten 4.0.10)
pnpm --filter @effect-libreoffice/wasm build:wasm:docker

# Or natively with Emscripten 4.0.10 activated
JOBS=$(nproc) pnpm --filter @effect-libreoffice/wasm build:wasm
```

Outputs are written to `packages/wasm/artifacts/`:

- `soffice.js` (modular ES factory `createLibreOfficeModule`)
- `soffice.wasm.br` (and optionally `soffice.wasm`)
- `soffice.data.br` (and optionally `soffice.data`)
- `soffice.data.js.metadata`
- `manifest.json` (versions, byte sizes, SHA-256 digests)

## Fetching Prebuilt Artifacts

```bash
pnpm --filter @effect-libreoffice/wasm fetch:wasm
```

You can also point the runtime at any custom directory containing the artifacts via `EFFECT_LIBREOFFICE_WASM_DIR=/path/to/artifacts`.

## License

MPL-2.0 (matching LibreOffice). See [LICENSE](./LICENSE).
