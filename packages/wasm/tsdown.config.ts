import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    types: "src/types.ts",
    loader: "src/loader.ts",
  },
  deps: {
    neverBundle: true,
  },
  exports: true,
  dts: true,
  define: {
    "import.meta.vitest": "undefined",
  },
});
