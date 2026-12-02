#!/usr/bin/env bash
set -euo pipefail

UNKERNEL_VERSION="0.2.0-261127-3b71fa5"
UNKERNEL_RELEASE_TAG="v0.2.0-261127-3b71fa5"

SHA256_WEB_MJS="4a288b646d77858c3d408080031bf8050c5f64a05d76b024bad68bb016cd37be"
SHA256_CORE_MJS="f2a6fb38706e3c109e9e16a5fb3838441186b20144cbe18aebb13fe03ff48a21"
SHA256_KERNEL_WASM_GZ="176cd263030e7a46d14df2445003e0fce6fa9843ecce6be8edd82aecee8cda77"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="${SCRIPT_DIR}/../public/wasm/unkernel"

NPM_TARBALL_URL="https://registry.npmjs.org/unkernel/-/unkernel-${UNKERNEL_VERSION}.tgz"
GITHUB_RELEASE_BASE="https://github.com/pithings/unkernel/releases/download/${UNKERNEL_RELEASE_TAG}"

TMP_DIR="$(mktemp -d)"
cleanup() {
    rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

verify_sha256() {
    local file="$1"
    local expected="$2"
    local actual
    if command -v sha256sum >/dev/null 2>&1; then
        actual="$(sha256sum "${file}" | awk '{print $1}')"
    else
        actual="$(shasum -a 256 "${file}" | awk '{print $1}')"
    fi
    if [[ "${actual}" != "${expected}" ]]; then
        echo "SHA-256 mismatch for ${file}: expected ${expected}, got ${actual}" >&2
        exit 1
    fi
}

install_atomic() {
    local src="$1"
    local dst="$2"
    local tmp_dst
    tmp_dst="$(mktemp "${dst}.tmp.XXXXXX")"
    cp "${src}" "${tmp_dst}"
    chmod 0644 "${tmp_dst}"
    mv -f "${tmp_dst}" "${dst}"
}

curl -fsSL --remove-on-error "${NPM_TARBALL_URL}" -o "${TMP_DIR}/unkernel.tgz"
tar -xzf "${TMP_DIR}/unkernel.tgz" -C "${TMP_DIR}" \
    package/dist/web.mjs \
    package/dist/_chunks/core.mjs

curl -fsSL --remove-on-error "${GITHUB_RELEASE_BASE}/unkernel.wasm.gz" -o "${TMP_DIR}/unkernel.wasm.gz"

verify_sha256 "${TMP_DIR}/package/dist/web.mjs" "${SHA256_WEB_MJS}"
verify_sha256 "${TMP_DIR}/package/dist/_chunks/core.mjs" "${SHA256_CORE_MJS}"
verify_sha256 "${TMP_DIR}/unkernel.wasm.gz" "${SHA256_KERNEL_WASM_GZ}"

mkdir -p "${OUT_DIR}/_chunks"

install_atomic "${TMP_DIR}/package/dist/web.mjs" "${OUT_DIR}/web.mjs"
install_atomic "${TMP_DIR}/package/dist/_chunks/core.mjs" "${OUT_DIR}/_chunks/core.mjs"
install_atomic "${TMP_DIR}/unkernel.wasm.gz" "${OUT_DIR}/unkernel.wasm.gz"

# To regenerate the Kali Linux rootfs image (kali.erofs), run:
#   ./build-kali-erofs.sh

ls -lh \
    "${OUT_DIR}/web.mjs" \
    "${OUT_DIR}/_chunks/core.mjs" \
    "${OUT_DIR}/unkernel.wasm.gz"
