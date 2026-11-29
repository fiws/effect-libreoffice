#!/usr/bin/env node
/**
 * Downloads prebuilt @effect-libreoffice/wasm artifacts from GitHub Releases
 * and verifies SHA-256 digests against manifest.json.
 *
 * Environment overrides:
 *   WASM_RELEASE_REPO  GitHub owner/repo (default: fiws/effect-libreoffice)
 *   WASM_RELEASE_TAG   Release tag (default: wasm-latest)
 *   WASM_BASE_URL      Direct base URL override (skips GitHub Releases URL template)
 *   WASM_OUTPUT_DIR    Target directory (default: packages/wasm/artifacts)
 *   GITHUB_TOKEN       Optional Bearer token for private repos / higher rate limits
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultOutputDir = path.resolve(__dirname, "..", "artifacts");

const repo = process.env.WASM_RELEASE_REPO ?? "fiws/effect-libreoffice";
const tag = process.env.WASM_RELEASE_TAG ?? "wasm-latest";
const outputDir = process.env.WASM_OUTPUT_DIR ?? defaultOutputDir;
const baseUrl =
  process.env.WASM_BASE_URL ??
  (tag === "wasm-latest"
    ? `https://github.com/${repo}/releases/latest/download`
    : `https://github.com/${repo}/releases/download/${tag}`);

const headers = {};
if (process.env.GITHUB_TOKEN) {
  headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
}

async function fetchBuffer(url) {
  const response = await fetch(url, { headers, redirect: "follow" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

async function main() {
  await mkdir(outputDir, { recursive: true });

  const manifestUrl = `${baseUrl.replace(/\/$/, "")}/manifest.json`;
  console.log(`Fetching WASM manifest from ${manifestUrl}...`);
  const manifestBuf = await fetchBuffer(manifestUrl);
  const manifest = JSON.parse(manifestBuf.toString("utf8"));

  if (!manifest.files || typeof manifest.files !== "object") {
    throw new Error("Invalid manifest.json: missing files map");
  }

  for (const [filename, meta] of Object.entries(manifest.files)) {
    const fileUrl = `${baseUrl.replace(/\/$/, "")}/${filename}`;
    console.log(`Downloading ${filename}...`);
    const buf = await fetchBuffer(fileUrl);
    const actualHash = sha256(buf);
    if (meta.sha256 && actualHash !== meta.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${filename}: expected ${meta.sha256}, got ${actualHash}`,
      );
    }
    await writeFile(path.join(outputDir, filename), buf);
    console.log(
      `  verified ${filename} (${(buf.byteLength / 1024 / 1024).toFixed(2)} MiB)`,
    );
  }

  await writeFile(path.join(outputDir, "manifest.json"), manifestBuf);
  console.log(
    `Fetched LibreOffice ${manifest.libreofficeTag} (${manifest.libreofficeCommit}) into ${outputDir}`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
