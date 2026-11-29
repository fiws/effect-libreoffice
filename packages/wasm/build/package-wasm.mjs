#!/usr/bin/env node
/**
 * Repacks LibreOffice Emscripten output into minimal, Brotli-compressed artifacts
 * with a verified SHA-256 manifest.json.
 *
 * - Strips headless-unused files (GtkBuilder .ui files, icon themes, splash images,
 *   redundant fonts) from soffice.data and rewrites soffice.data.js.metadata offsets.
 * - Normalizes any build-directory paths inside soffice.js.
 * - Compresses soffice.wasm and soffice.data with Brotli quality 11 (native node:zlib).
 * - Emits manifest.json with versions, byte sizes, and SHA-256 digests.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";

function parseArgs(argv) {
  const args = {
    input: "",
    output: "",
    exclude: "",
    loTag: "unknown",
    loCommit: "unknown",
    emscripten: "unknown",
    keepRaw: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--input":
        args.input = argv[++i] ?? "";
        break;
      case "--output":
        args.output = argv[++i] ?? "";
        break;
      case "--exclude":
        args.exclude = argv[++i] ?? "";
        break;
      case "--lo-tag":
        args.loTag = argv[++i] ?? "unknown";
        break;
      case "--lo-commit":
        args.loCommit = argv[++i] ?? "unknown";
        break;
      case "--emscripten":
        args.emscripten = argv[++i] ?? "unknown";
        break;
      case "--keep-raw":
        args.keepRaw = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!args.input || !args.output) {
    throw new Error(
      "Usage: package-wasm.mjs --input <dir> --output <dir> [--exclude <file>] [--keep-raw]",
    );
  }
  return args;
}

function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

async function loadExclusions(excludePath) {
  if (!excludePath) return [];
  const raw = await readFile(excludePath, "utf8");
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((pattern) => ({ pattern, regex: globToRegExp(pattern) }));
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function compressBrotli(buf) {
  return brotliCompressSync(buf, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buf.byteLength,
    },
  });
}

function repackData(rawData, rawMetadata, exclusions) {
  const metadata = JSON.parse(rawMetadata);
  const keptFiles = [];
  const chunks = [];
  let offset = 0;
  let removedCount = 0;
  let removedBytes = 0;

  for (const entry of metadata.files) {
    const filename = entry.filename;
    const size = entry.end - entry.start;
    const isExcluded = exclusions.some((rule) => rule.regex.test(filename));

    if (isExcluded) {
      removedCount += 1;
      removedBytes += size;
      continue;
    }

    const slice = rawData.subarray(entry.start, entry.end);
    chunks.push(slice);
    keptFiles.push({
      ...entry,
      start: offset,
      end: offset + size,
    });
    offset += size;
  }

  const repackedData = Buffer.concat(chunks, offset);
  const repackedMetadata = {
    ...metadata,
    files: keptFiles,
    remote_package_size: offset,
  };

  return {
    data: repackedData,
    metadataJson: JSON.stringify(repackedMetadata),
    removedCount,
    removedBytes,
    keptCount: keptFiles.length,
  };
}

function normalizeSofficeJs(jsSource) {
  return jsSource
    .replace(
      /PACKAGE_NAME\s*=\s*["'][^"']*emscripten_fs_image\/soffice\.data["']/g,
      'PACKAGE_NAME="soffice.data"',
    )
    .replace(
      /datafile_[^"']*emscripten_fs_image\/soffice\.data/g,
      "datafile_soffice.data",
    );
}

async function fileExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await mkdir(args.output, { recursive: true });

  const exclusions = await loadExclusions(args.exclude);

  const wasmPath = path.join(args.input, "soffice.wasm");
  const jsPath = path.join(args.input, "soffice.js");
  const dataPath = path.join(args.input, "soffice.data");
  const metaPath = path.join(args.input, "soffice.data.js.metadata");
  const workerPath = path.join(args.input, "soffice.worker.js");

  const [wasmRaw, jsRaw, dataRaw, metaRaw] = await Promise.all([
    readFile(wasmPath),
    readFile(jsPath, "utf8"),
    readFile(dataPath),
    readFile(metaPath, "utf8"),
  ]);

  const {
    data: repackedData,
    metadataJson,
    removedCount,
    removedBytes,
    keptCount,
  } = repackData(dataRaw, metaRaw, exclusions);

  console.log(
    `Repacked soffice.data: kept ${keptCount} files, stripped ${removedCount} files (${(removedBytes / 1024 / 1024).toFixed(2)} MiB saved)`,
  );

  const normalizedJs = Buffer.from(normalizeSofficeJs(jsRaw), "utf8");
  const metadataBuf = Buffer.from(metadataJson, "utf8");

  console.log("Compressing soffice.wasm with Brotli (quality 11)...");
  const wasmBr = compressBrotli(wasmRaw);

  console.log("Compressing soffice.data with Brotli (quality 11)...");
  const dataBr = compressBrotli(repackedData);

  const writes = [
    writeFile(path.join(args.output, "soffice.js"), normalizedJs),
    writeFile(path.join(args.output, "soffice.data.js.metadata"), metadataBuf),
    writeFile(path.join(args.output, "soffice.wasm.br"), wasmBr),
    writeFile(path.join(args.output, "soffice.data.br"), dataBr),
  ];

  if (args.keepRaw) {
    writes.push(
      writeFile(path.join(args.output, "soffice.wasm"), wasmRaw),
      writeFile(path.join(args.output, "soffice.data"), repackedData),
    );
  }

  let hasWorkerJs = false;
  let workerBuf = null;
  if (await fileExists(workerPath)) {
    hasWorkerJs = true;
    workerBuf = await readFile(workerPath);
    writes.push(
      writeFile(path.join(args.output, "soffice.worker.js"), workerBuf),
    );
  }

  await Promise.all(writes);

  const files = {
    "soffice.js": {
      size: normalizedJs.byteLength,
      sha256: sha256(normalizedJs),
    },
    "soffice.data.js.metadata": {
      size: metadataBuf.byteLength,
      sha256: sha256(metadataBuf),
    },
    "soffice.wasm.br": {
      encoding: "br",
      size: wasmBr.byteLength,
      uncompressedSize: wasmRaw.byteLength,
      sha256: sha256(wasmBr),
      uncompressedSha256: sha256(wasmRaw),
    },
    "soffice.data.br": {
      encoding: "br",
      size: dataBr.byteLength,
      uncompressedSize: repackedData.byteLength,
      sha256: sha256(dataBr),
      uncompressedSha256: sha256(repackedData),
    },
  };

  if (hasWorkerJs && workerBuf) {
    files["soffice.worker.js"] = {
      size: workerBuf.byteLength,
      sha256: sha256(workerBuf),
    };
  }

  const manifest = {
    schemaVersion: 1,
    libreofficeTag: args.loTag,
    libreofficeCommit: args.loCommit,
    emscriptenVersion: args.emscripten,
    builtAt: new Date().toISOString(),
    modules: ["writer", "calc", "impress"],
    compressedTotalBytes:
      normalizedJs.byteLength +
      metadataBuf.byteLength +
      wasmBr.byteLength +
      dataBr.byteLength +
      (workerBuf ? workerBuf.byteLength : 0),
    uncompressedTotalBytes:
      normalizedJs.byteLength +
      metadataBuf.byteLength +
      wasmRaw.byteLength +
      repackedData.byteLength +
      (workerBuf ? workerBuf.byteLength : 0),
    files,
  };

  await writeFile(
    path.join(args.output, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  console.log(
    `Packaged total: ${(manifest.compressedTotalBytes / 1024 / 1024).toFixed(2)} MiB compressed / ${(manifest.uncompressedTotalBytes / 1024 / 1024).toFixed(2)} MiB uncompressed`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
