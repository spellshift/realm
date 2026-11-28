#!/usr/bin/env bash
set -euo pipefail

UNKERNEL_VERSION="0.2.0-261127-3b71fa5"
UNKERNEL_RELEASE_TAG="v0.2.0-261127-3b71fa5"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="${SCRIPT_DIR}/../public/wasm/unkernel"

NPM_TARBALL_URL="https://registry.npmjs.org/unkernel/-/unkernel-${UNKERNEL_VERSION}.tgz"
GITHUB_RELEASE_BASE="https://github.com/pithings/unkernel/releases/download/${UNKERNEL_RELEASE_TAG}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

mkdir -p "${OUT_DIR}/_chunks"

curl -fsSL "${NPM_TARBALL_URL}" -o "${TMP_DIR}/unkernel.tgz"
tar -xzf "${TMP_DIR}/unkernel.tgz" -C "${TMP_DIR}" \
    package/dist/web.mjs \
    package/dist/_chunks/core.mjs

cp "${TMP_DIR}/package/dist/web.mjs" "${OUT_DIR}/web.mjs"
cp "${TMP_DIR}/package/dist/_chunks/core.mjs" "${OUT_DIR}/_chunks/core.mjs"

curl -fsSL "${GITHUB_RELEASE_BASE}/unkernel.wasm.gz" -o "${OUT_DIR}/unkernel.wasm.gz"
curl -fsSL "${GITHUB_RELEASE_BASE}/alpine.erofs" -o "${OUT_DIR}/alpine.erofs"

ls -lh \
    "${OUT_DIR}/web.mjs" \
    "${OUT_DIR}/_chunks/core.mjs" \
    "${OUT_DIR}/unkernel.wasm.gz" \
    "${OUT_DIR}/alpine.erofs"
