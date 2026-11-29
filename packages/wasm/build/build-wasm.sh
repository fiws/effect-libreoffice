#!/usr/bin/env bash
# Cross-compile minimal headless LibreOffice 26.8.3 to WebAssembly (Emscripten 4.0.10)
# and package Brotli-compressed runtime artifacts with SHA-256 manifest.
#
# Environment overrides:
#   JOBS            Parallel compile jobs (default: nproc)
#   WORK_DIR        Scratch directory for git checkout & build (default: ./build/work)
#   TARBALL_DIR     Cache directory for LibreOffice external tarballs (default: $WORK_DIR/tarballs)
#   OUTPUT_DIR      Destination directory for packaged artifacts (default: ../artifacts)
#   LO_TAG          LibreOffice git tag/branch override (default: from versions.env)
#   ENABLE_CCACHE   Use ccache if installed: 1|0 (default: 1)
#   KEEP_RAW        Keep uncompressed .wasm/.data alongside .br files: 1|0 (default: 1)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

# shellcheck source=versions.env
source "${SCRIPT_DIR}/versions.env"

JOBS="${JOBS:-$(nproc)}"
WORK_DIR="${WORK_DIR:-${SCRIPT_DIR}/work}"
TARBALL_DIR="${TARBALL_DIR:-${WORK_DIR}/tarballs}"
OUTPUT_DIR="${OUTPUT_DIR:-${PKG_DIR}/artifacts}"
ENABLE_CCACHE="${ENABLE_CCACHE:-1}"
KEEP_RAW="${KEEP_RAW:-1}"
LO_SRC="${WORK_DIR}/libreoffice-core"

log() {
  printf '\n[%s] %s\n' "$(date -u +'%H:%M:%S')" "$*"
}

if ! command -v emcc >/dev/null 2>&1; then
  if [ -f "${EMSDK:-/opt/emsdk}/emsdk_env.sh" ]; then
    # shellcheck disable=SC1091
    source "${EMSDK:-/opt/emsdk}/emsdk_env.sh"
  else
    echo "ERROR: emcc not found. Activate Emscripten ${EMSDK_VERSION} or use build/Dockerfile." >&2
    exit 1
  fi
fi

EM_VERSION="$(emcc -dumpversion)"
if [ "${EM_VERSION}" != "${EMSDK_VERSION}" ]; then
  echo "WARNING: Building with Emscripten ${EM_VERSION}; pinned version is ${EMSDK_VERSION}." >&2
fi

mkdir -p "${WORK_DIR}" "${TARBALL_DIR}" "${OUTPUT_DIR}"

# 1. Fetch pinned LibreOffice source
if [ ! -d "${LO_SRC}/.git" ]; then
  log "Cloning LibreOffice ${LO_TAG} (shallow)..."
  git clone --depth 1 --branch "${LO_TAG}" "${LO_GIT_URL}" "${LO_SRC}"
else
  log "Using existing checkout in ${LO_SRC}"
fi

# 2. Apply patches cleanly
log "Applying LibreOffice WASM patches..."
for patch in "${SCRIPT_DIR}"/patches/*.patch; do
  [ -e "${patch}" ] || continue
  name="$(basename "${patch}")"
  if git -C "${LO_SRC}" apply --reverse --check "${patch}" >/dev/null 2>&1; then
    echo "  - ${name} (already applied)"
  elif git -C "${LO_SRC}" apply --check "${patch}" >/dev/null 2>&1; then
    echo "  - ${name} (applying)"
    git -C "${LO_SRC}" apply "${patch}"
  else
    echo "ERROR: Patch ${name} failed to apply cleanly against ${LO_TAG}!" >&2
    git -C "${LO_SRC}" apply --check "${patch}" || true
    exit 1
  fi
done

# 3. Generate autogen.input
log "Configuring LibreOffice (${LO_TAG}, jobs=${JOBS})..."
cp "${SCRIPT_DIR}/autogen.input" "${LO_SRC}/autogen.input"
{
  echo ""
  echo "# Build-machine specific options"
  echo "--with-parallelism=${JOBS}"
  echo "--with-external-tar=${TARBALL_DIR}"
  if [ "${ENABLE_CCACHE}" = "1" ] && command -v ccache >/dev/null 2>&1; then
    echo "--enable-ccache"
    echo "--with-build-platform-configure-options=--enable-ccache"
  fi
} >> "${LO_SRC}/autogen.input"

cd "${LO_SRC}"
if [ ! -f config_host.mk ] || [ autogen.input -nt config_host.mk ]; then
  ./autogen.sh
fi

# 4. Build LibreOffice WASM
# gbuild occasionally hits a directory creation race during the initial cross-toolset phase;
# retrying once resolves it cleanly.
log "Building LibreOffice WASM (started $(date -u))..."
make -j"${JOBS}" || make -j"${JOBS}"

LO_COMMIT="$(git -C "${LO_SRC}" rev-parse --short=12 HEAD)"
INST_DIR="${LO_SRC}/workdir/installation/LibreOffice/emscripten"
if [ ! -f "${INST_DIR}/soffice.wasm" ]; then
  INST_DIR="${LO_SRC}/instdir/program"
fi

# 5. Repack soffice.data, compress artifacts, and generate manifest.json
log "Packaging and compressing WASM artifacts into ${OUTPUT_DIR}..."
node "${SCRIPT_DIR}/package-wasm.mjs" \
  --input "${INST_DIR}" \
  --output "${OUTPUT_DIR}" \
  --exclude "${SCRIPT_DIR}/data-exclude.txt" \
  --lo-tag "${LO_TAG}" \
  --lo-commit "${LO_COMMIT}" \
  --emscripten "${EM_VERSION}" \
  $([ "${KEEP_RAW}" = "1" ] && echo "--keep-raw" || true)

log "Build complete! Artifacts in ${OUTPUT_DIR}:"
ls -lh "${OUTPUT_DIR}"
