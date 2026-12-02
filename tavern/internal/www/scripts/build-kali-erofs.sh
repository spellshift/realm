#!/usr/bin/env bash
set -euo pipefail

# Build a reproducible Kali Linux (kali-rolling arm64) EROFS rootfs image for
# unkernel (Ghost Shell) without requiring root or Docker.
#
# Output: tavern/internal/www/public/wasm/unkernel/kali.erofs
#
# Optional overrides:
#   KALI_TARBALL=/path/to/kali-arm64.tar.gz   Use a local rootfs tarball
#   KALI_BUILD_CACHE=/path/to/cache           Reuse downloaded sources & erofs-utils
#   OUT_PATH=/path/to/kali.erofs              Override output file path

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_PATH="${OUT_PATH:-${SCRIPT_DIR}/../public/wasm/unkernel/kali.erofs}"
CACHE_DIR="${KALI_BUILD_CACHE:-/tmp/kali-build/dl}"

# Pinned kalilinux/kali-rolling linux/arm64 rootfs blob (Docker Hub)
KALI_VERSION="2026.3"
KALI_LAYER_DIGEST="sha256:48ecb18dafa5306f8fdabfed24ea008baaae35732e4aca21f11a8e48b2cf3d5a"
KALI_LAYER_SHA256="${KALI_LAYER_DIGEST#sha256:}"

# Pinned host tools (same versions & patch as pithings/unkernel v0.2.0-261127-3b71fa5)
EROFS_UTILS_VERSION="1.9.4"
EROFS_UTILS_URL="https://git.kernel.org/pub/scm/linux/kernel/git/xiang/erofs-utils.git/snapshot/erofs-utils-${EROFS_UTILS_VERSION}.tar.gz"
EROFS_UTILS_SHA256="7d135aa2550326a5acf20f53c518aea5a8900015ce50700044e40f818c31dd80"

LZ4_VERSION="1.10.0"
LZ4_URL="https://github.com/lz4/lz4/releases/download/v${LZ4_VERSION}/lz4-${LZ4_VERSION}.tar.gz"
LZ4_SHA256="537512904744b35e232912055ccf8ec66d768639ff3abe5788d90d792ec5f48b"

ZSTD_VERSION="1.5.7"
ZSTD_URL="https://github.com/facebook/zstd/releases/download/v${ZSTD_VERSION}/zstd-${ZSTD_VERSION}.tar.gz"
ZSTD_SHA256="eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3"

EROFS_PATCH_URL="https://raw.githubusercontent.com/pithings/unkernel/v0.2.0-261127-3b71fa5/guest/tools/erofs-utils-patches/0001-mkfs.erofs-lay-out-file-data-in-tar-stream-order.patch"
EROFS_PATCH_SHA256="43b3d1a42d9f7636a1df0a6202fdac28a5fb102969168dccd38cb0bc18644a68"

for tool in curl gcc patch python3 tar gzip; do
    command -v "${tool}" >/dev/null 2>&1 || {
        echo "Missing required host tool: ${tool}" >&2
        exit 1
    }
done

mkdir -p "${CACHE_DIR}"
WORK_DIR="$(mktemp -d)"
cleanup() {
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

sha256_file() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print $1}'
    else
        shasum -a 256 "$1" | awk '{print $1}'
    fi
}

verify_sha256() {
    local file="$1"
    local expected="$2"
    local actual
    actual="$(sha256_file "${file}")"
    if [[ "${actual}" != "${expected}" ]]; then
        echo "SHA-256 mismatch for ${file}: expected ${expected}, got ${actual}" >&2
        exit 1
    fi
}

fetch_verified() {
    local url="$1"
    local dst="$2"
    local expected="$3"
    if [[ -f "${dst}" ]] && [[ "$(sha256_file "${dst}")" == "${expected}" ]]; then
        return 0
    fi
    local tmp="${dst}.tmp.$$"
    curl -fsSL --remove-on-error "${url}" -o "${tmp}"
    verify_sha256 "${tmp}" "${expected}"
    mv -f "${tmp}" "${dst}"
}

install_atomic() {
    local src="$1"
    local dst="$2"
    mkdir -p "$(dirname "${dst}")"
    local tmp_dst
    tmp_dst="$(mktemp "${dst}.tmp.XXXXXX")"
    cp "${src}" "${tmp_dst}"
    chmod 0644 "${tmp_dst}"
    mv -f "${tmp_dst}" "${dst}"
}

build_erofs_utils() {
    local dest="${CACHE_DIR}/erofs-utils-patched-${EROFS_UTILS_VERSION}"
    local stamp="${dest}/.stamp"
    local want="${EROFS_UTILS_VERSION}-${EROFS_PATCH_SHA256:0:16}-${LZ4_VERSION}-${ZSTD_VERSION}"
    if [[ -x "${dest}/bin/mkfs.erofs" && -x "${dest}/bin/fsck.erofs" && -x "${dest}/bin/dump.erofs" ]] &&
       [[ "$(cat "${stamp}" 2>/dev/null || true)" == "${want}" ]]; then
        echo "${dest}/bin"
        return 0
    fi

    fetch_verified "${EROFS_UTILS_URL}" "${CACHE_DIR}/erofs-utils-${EROFS_UTILS_VERSION}.tar.gz" "${EROFS_UTILS_SHA256}" >&2
    fetch_verified "${LZ4_URL}" "${CACHE_DIR}/lz4-${LZ4_VERSION}.tar.gz" "${LZ4_SHA256}" >&2
    fetch_verified "${ZSTD_URL}" "${CACHE_DIR}/zstd-${ZSTD_VERSION}.tar.gz" "${ZSTD_SHA256}" >&2
    fetch_verified "${EROFS_PATCH_URL}" "${CACHE_DIR}/0001-tar-order.patch" "${EROFS_PATCH_SHA256}" >&2

    rm -rf "${dest}"
    local src="${dest}/src" obj="${dest}/obj"
    mkdir -p "${src}" "${obj}" "${dest}/bin"
    for t in "erofs-utils-${EROFS_UTILS_VERSION}" "lz4-${LZ4_VERSION}" "zstd-${ZSTD_VERSION}"; do
        tar -xzf "${CACHE_DIR}/${t}.tar.gz" -C "${src}"
    done

    local e="${src}/erofs-utils-${EROFS_UTILS_VERSION}"
    local l="${src}/lz4-${LZ4_VERSION}/lib"
    local z="${src}/zstd-${ZSTD_VERSION}/lib"
    patch -d "${e}" -p1 --forward --batch --no-backup-if-mismatch -s < "${CACHE_DIR}/0001-tar-order.patch"

    cat > "${obj}/config.h" <<EOF
#define PACKAGE_VERSION "${EROFS_UTILS_VERSION}"
#define LZ4_ENABLED 1
#define LZ4HC_ENABLED 1
#define HAVE_LIBZSTD 1
#define HAVE_ZSTD_GETFRAMECONTENTSIZE 1
#define EROFS_MT_ENABLED 1
#define HAVE_PTHREAD_H 1
#define HAVE_ENDIAN_H 1
#define HAVE_LINUX_FALLOC_H 1
#define HAVE_LINUX_FS_H 1
#define HAVE_LINUX_TYPES_H 1
#define HAVE_LINUX_XATTR_H 1
#define HAVE_SYS_IOCTL_H 1
#define HAVE_SYS_RANDOM_H 1
#define HAVE_SYS_RESOURCE_H 1
#define HAVE_SYS_SENDFILE_H 1
#define HAVE_SYS_STATFS_H 1
#define HAVE_SYS_SYSMACROS_H 1
#define HAVE_SYS_XATTR_H 1
#define HAVE_UNISTD_H 1
#define HAVE_STRUCT_STAT_ST_ATIM 1
#define HAVE_MEMRCHR 1
#define HAVE_COPY_FILE_RANGE 1
#define HAVE_FALLOCATE 1
#define HAVE_GETRANDOM 1
#define HAVE_GETRLIMIT 1
#define HAVE_GETTID 1
#define HAVE_LGETXATTR 1
#define HAVE_LLISTXATTR 1
#define HAVE_LSETXATTR 1
#define HAVE_PREAD64 1
#define HAVE_PWRITE64 1
#define HAVE_PWRITEV 1
#define HAVE_POSIX_FADVISE 1
#define HAVE_FSTATFS 1
#define HAVE_SENDFILE 1
#define HAVE_SYSCONF 1
#define HAVE_UTIMENSAT 1
EOF

    local cc=(gcc -O2 -g0 -D_GNU_SOURCE -D_FILE_OFFSET_BITS=64)
    local lib=(
        config io cache super inode xattr exclude namei data compress compressor zmap decompress
        compress_hints hashmap sha256 blobchunk dir fragments dedupe uuid_unparse uuid tar block_list
        rebuild diskbuf bitops dedupe_ext vmdk metabox global importer base64 kite_deflate
        compressor_deflate compressor_lz4 compressor_lz4hc compressor_libzstd xxhash workqueue gzran
        remotes/oci remotes/docker_config
    )
    local jobs=()
    local f p
    for f in "${lib[@]}"; do
        jobs+=("${e}/lib/${f}.c|-DHAVE_CONFIG_H -include ${obj}/config.h -I${obj} -I${e}/include -I${e}/lib -I${l} -I${z}")
    done
    for p in mkfs fsck dump; do
        jobs+=("${e}/${p}/main.c|-DHAVE_CONFIG_H -include ${obj}/config.h -I${obj} -I${e}/include -I${e}/lib")
    done
    for f in lz4 lz4hc; do
        jobs+=("${l}/${f}.c|")
    done
    for f in "${z}"/common/*.c "${z}"/compress/*.c "${z}"/decompress/*.c; do
        jobs+=("${f}|-DZSTD_DISABLE_ASM=1 -DZSTD_MULTITHREAD=0 -DZSTD_LEGACY_SUPPORT=0")
    done

    export src obj
    printf '%s\n' "${cc[@]}" > "${obj}/cc.args"
    printf '%s\n' "${jobs[@]}" | xargs -P "$(nproc)" -I{} bash -c '
        mapfile -t cc < "$obj/cc.args"
        f=${1%%|*} flags=${1#*|}
        g=${f#"$src"/}
        o="$obj/$(echo "${g%.c}" | tr / _).o"
        "${cc[@]}" $flags -w -c -o "$o" "$f"
    ' _ {}

    local common=()
    local o
    for o in "${obj}"/*.o; do
        case "${o}" in
            *_mkfs_main.o|*_fsck_main.o|*_dump_main.o) ;;
            *) common+=("${o}") ;;
        esac
    done
    for p in mkfs fsck dump; do
        "${cc[@]}" -s -o "${dest}/bin/${p}.erofs" "${obj}/erofs-utils-${EROFS_UTILS_VERSION}_${p}_main.o" "${common[@]}" -lpthread
    done
    rm -rf "${src}" "${obj}"
    echo "${want}" > "${stamp}"
    echo "${dest}/bin"
}

fetch_kali_tarball() {
    local dst="${CACHE_DIR}/kali-rolling-arm64.tar.gz"
    if [[ -n "${KALI_TARBALL:-}" ]]; then
        echo "${KALI_TARBALL}"
        return 0
    fi
    if [[ -f "${dst}" ]] && [[ "$(sha256_file "${dst}")" == "${KALI_LAYER_SHA256}" ]]; then
        echo "${dst}"
        return 0
    fi
    echo "Downloading pinned kalilinux/kali-rolling arm64 rootfs blob..." >&2
    local tmp="${dst}.tmp.$$"
    python3 - "${KALI_LAYER_DIGEST}" "${tmp}" <<'EOF'
import hashlib, json, sys, urllib.request

digest, out_path = sys.argv[1], sys.argv[2]
tok_url = "https://auth.docker.io/token?service=registry.docker.io&scope=repository:kalilinux/kali-rolling:pull"
tok = json.loads(urllib.request.urlopen(tok_url).read())["token"]
req = urllib.request.Request(
    "https://registry-1.docker.io/v2/kalilinux/kali-rolling/blobs/" + digest,
    headers={"Authorization": f"Bearer {tok}"},
)
h = hashlib.sha256()
with urllib.request.urlopen(req) as resp, open(out_path, "wb") as out:
    while True:
        chunk = resp.read(1 << 20)
        if not chunk:
            break
        out.write(chunk)
        h.update(chunk)
got = "sha256:" + h.hexdigest()
if got != digest:
    sys.exit(f"Kali rootfs digest mismatch: expected {digest}, got {got}")
EOF
    mv -f "${tmp}" "${dst}"
    echo "${dst}"
}

EROFS_BIN="$(build_erofs_utils)"
KALI_TGZ="$(fetch_kali_tarball)"
echo "Using erofs-utils: ${EROFS_BIN}"
echo "Using Kali rootfs: ${KALI_TGZ}"

STAGE="${WORK_DIR}/stage"
mkdir -p "${STAGE}"
tar -xzf "${KALI_TGZ}" -C "${STAGE}" --no-same-owner
chmod -R u+rwX "${STAGE}"

# Slim docs, man pages, info pages, lintian overrides, and non-English locales
# (same footprint reduction as official debian:trixie-slim).
rm -rf "${STAGE}/usr/share/doc"/* \
       "${STAGE}/usr/share/man"/* \
       "${STAGE}/usr/share/info"/* \
       "${STAGE}/usr/share/lintian"/*
if [[ -d "${STAGE}/usr/share/locale" ]]; then
    find "${STAGE}/usr/share/locale" -mindepth 1 -maxdepth 1 \
        ! -name 'en*' ! -name 'locale.alias' -exec rm -rf {} +
fi

# Configure dpkg to keep future apt installs slim as well.
mkdir -p "${STAGE}/etc/dpkg/dpkg.cfg.d"
cat > "${STAGE}/etc/dpkg/dpkg.cfg.d/01_nodoc" <<'EOF'
path-exclude /usr/share/doc/*
path-include /usr/share/doc/*/copyright
path-exclude /usr/share/man/*
path-exclude /usr/share/info/*
path-exclude /usr/share/lintian/*
path-exclude /usr/share/locale/*
path-include /usr/share/locale/en*
path-include /usr/share/locale/locale.alias
EOF
chmod 0644 "${STAGE}/etc/dpkg/dpkg.cfg.d/01_nodoc"

# Non-interactive debconf for unattended apt installs in Ghost Shell.
if [[ -f "${STAGE}/var/cache/debconf/config.dat" ]]; then
    sed -i '/^Name: debconf\/frontend$/,/^$/ s/^Value: .*/Value: Noninteractive/' "${STAGE}/var/cache/debconf/config.dat"
    grep -q '^Value: Noninteractive$' "${STAGE}/var/cache/debconf/config.dat" || {
        echo "Failed to set debconf/frontend=Noninteractive" >&2
        exit 1
    }
fi

# Remove Docker's policy-rc.d stub (exit 101).
if [[ -e "${STAGE}/usr/sbin/policy-rc.d" ]]; then
    rm -f "${STAGE}/usr/sbin/policy-rc.d"
fi

# Configure apt for unkernel (no recommends, no pdiffs, no pty, pin out systemd-sysv).
mkdir -p "${STAGE}/etc/apt/apt.conf.d" "${STAGE}/etc/apt/preferences.d"
cat > "${STAGE}/etc/apt/apt.conf.d/90kw" <<'EOF'
// unkernel
APT::Install-Recommends "false";
Acquire::PDiffs "false";
Dpkg::Use-Pty "false";
EOF
chmod 0644 "${STAGE}/etc/apt/apt.conf.d/90kw"

cat > "${STAGE}/etc/apt/preferences.d/kw-init" <<'EOF'
Explanation: unkernel: PID 1 is /usr/local/sbin/kw-init; prevent systemd-sysv from replacing /sbin/init.
Package: systemd-sysv
Pin: release *
Pin-Priority: -1
EOF
chmod 0644 "${STAGE}/etc/apt/preferences.d/kw-init"

# Hostname and hosts.
echo "kali" > "${STAGE}/etc/hostname"
chmod 0644 "${STAGE}/etc/hostname"
cat > "${STAGE}/etc/hosts" <<'EOF'
127.0.0.1	localhost
127.0.1.1	kali
::1	localhost ip6-localhost ip6-loopback
EOF
chmod 0644 "${STAGE}/etc/hosts"

# Unkernel distro marker.
mkdir -p "${STAGE}/usr/lib" "${STAGE}/usr/local/sbin" "${STAGE}/etc/profile.d"
echo "kali" > "${STAGE}/usr/lib/kw-distro"
chmod 0644 "${STAGE}/usr/lib/kw-distro"

# PID 1 init for unkernel (/usr/local/sbin/kw-init + /usr/sbin/init symlink).
cat > "${STAGE}/usr/local/sbin/kw-init" <<'EOF'
#!/bin/bash
# unkernel: PID 1 of the Kali Linux image.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin
if [ $$ != 1 ]; then
	echo "kw-init: not PID 1" >&2
	exit 1
fi
/usr/lib/kw/rc
/usr/lib/kw/welcome
/usr/lib/kw/net background

rc() {
	echo "$1 $2" > /run/kw-runlevel
	local links="/etc/rc$2.d/[SK][0-9][0-9]*"
	[ "$1" != N ] || links="/etc/rc$2.d/S[0-9][0-9]*"
	compgen -G "$links" >/dev/null || return 0
	[ -x /etc/init.d/rc ] || return 0
	[ "$1" != N ] || /usr/lib/kw/net wait
	RUNLEVEL=$2 PREVLEVEL=$1 /etc/init.d/rc "$2"
}
rc N 2

action=
trap 'action=poweroff' USR1
trap 'action=reboot' USR2
: > /run/kw-init
export HOME=/root
cd /root
declare -A role started
console() { setsid -c /usr/bin/kwbox tty login <>/dev/hvc0 >&0 2>&0 & role[$!]=console; started[$!]=$SECONDS; }
kwtty() { { /usr/lib/kw/net wait 2>/dev/null; exec /usr/bin/kwbox tty serve; } </dev/null & role[$!]=kwtty; started[$!]=$SECONDS; }
console
kwtty
if [ -d /var/lib/dbus ] && [ ! -s /var/lib/dbus/machine-id ] && [ ! -s /etc/machine-id ]; then
	{ sleep 1; read -r id < /proc/sys/kernel/random/uuid && echo "${id//-/}" > /var/lib/dbus/machine-id; } </dev/null &
fi
while [ -z "$action" ]; do
	pid=
	wait -n -p pid || true
	[ -n "$pid" ] && [ -n "${role[$pid]-}" ] || continue
	r=${role[$pid]}
	[ $((SECONDS - started[$pid])) -ge 1 ] || sleep 1
	unset "role[$pid]" "started[$pid]"
	[ -n "$action" ] || $r
done

trap '' USR1 USR2
if [ "$action" = reboot ]; then rc 2 6; else rc 2 0; fi
exec 3>&2 2>/dev/null
kill -TERM -1
sleep 0.2
kill -KILL -1
wait
/usr/lib/kw/shutdown 2>&3
exec /run/kw-lower/bin/busybox "$action" -f 2>&3
EOF
chmod 0755 "${STAGE}/usr/local/sbin/kw-init"
ln -sfn /usr/local/sbin/kw-init "${STAGE}/usr/sbin/init"

cat > "${STAGE}/usr/sbin/runlevel" <<'EOF'
#!/bin/sh
if [ -s /run/kw-runlevel ]; then
	cat /run/kw-runlevel
else
	echo unknown
	exit 1
fi
EOF
chmod 0755 "${STAGE}/usr/sbin/runlevel"

for cmd_sig in "poweroff:USR1" "halt:USR1" "reboot:USR2"; do
    cmd="${cmd_sig%%:*}"
    sig="${cmd_sig#*:}"
    cat > "${STAGE}/usr/local/sbin/${cmd}" <<EOF
#!/bin/sh
trap 'exit 0' TERM
if [ "\$(id -u)" != 0 ]; then
	sudo -n /usr/local/sbin/${cmd} "\$@"
	exit
fi
kill -${sig} 1
sleep 10
EOF
    chmod 0755 "${STAGE}/usr/local/sbin/${cmd}"
done

# Ensure UTF-8 locale is set for login shells so Kali's prompt renders cleanly.
cat > "${STAGE}/etc/profile.d/kw-locale.sh" <<'EOF'
export LANG=${LANG:-C.UTF-8}
EOF
chmod 0644 "${STAGE}/etc/profile.d/kw-locale.sh"

# Source unkernel's kw shrc for interactive non-login bash shells.
if ! grep -q '/usr/lib/kw/shrc' "${STAGE}/etc/bash.bashrc"; then
    printf '\n# unkernel: load kw profile hooks in non-login interactive shells\n[ -r /usr/lib/kw/shrc ] && . /usr/lib/kw/shrc\n' >> "${STAGE}/etc/bash.bashrc"
fi

# Build a reproducible tar stream preserving upstream owners, modes, hard links,
# and device nodes without requiring root, then move boot-critical files to the
# front so mkfs.erofs --sort=tar packs them into a single HTTP prefetch range.
RAW_TAR="${WORK_DIR}/kali.tar"
ORDERED_TAR="${WORK_DIR}/kali-ordered.tar"
BOOT_LIST="${WORK_DIR}/boot-files"

IMAGE_ID="$(python3 - "${STAGE}" "${KALI_TGZ}" "${RAW_TAR}" "kali-${KALI_VERSION}" <<'EOF'
import hashlib, os, stat, sys, tarfile

stage, upstream, out, prefix = sys.argv[1:5]
ID_FILE = "usr/lib/kw-image"

def norm(name):
    n = name
    while n.startswith("./"):
        n = n[2:]
    n = n.strip("/")
    return "" if n in ("", ".") else n

def walk(root):
    res = [""]
    def rec(rel):
        full = os.path.join(root, rel) if rel else root
        for name in sorted(os.listdir(full), key=os.fsencode):
            p = f"{rel}/{name}" if rel else name
            res.append(p)
            if stat.S_ISDIR(os.lstat(os.path.join(root, p)).st_mode):
                rec(p)
    rec("")
    return res

up = {}
with tarfile.open(upstream) as t:
    for m in t.getmembers():
        up[norm(m.name)] = m
epoch = max(m.mtime for m in up.values())

entries = []
inodes = {}
for p in walk(stage):
    full = os.path.join(stage, p) if p else stage
    st = os.lstat(full)
    u = up.get(p)
    i = tarfile.TarInfo("./" + p if p else ".")
    if u is not None:
        i.mode, i.uid, i.gid = u.mode & 0o7777, u.uid, u.gid
        i.mtime = u.mtime if int(st.st_mtime) == u.mtime else epoch
    else:
        i.mode, i.uid, i.gid = stat.S_IMODE(st.st_mode), 0, 0
        i.mtime = epoch
    i.uname = i.gname = ""
    src = None
    if stat.S_ISDIR(st.st_mode):
        i.type = tarfile.DIRTYPE
    elif stat.S_ISLNK(st.st_mode):
        i.type = tarfile.SYMTYPE
        i.linkname = os.readlink(full)
        i.mode = 0o777
    elif stat.S_ISREG(st.st_mode):
        key = (st.st_dev, st.st_ino)
        if st.st_nlink > 1 and key in inodes:
            i.type = tarfile.LNKTYPE
            i.linkname = "./" + inodes[key]
        else:
            inodes[key] = p
            i.type = tarfile.REGTYPE
            i.size = st.st_size
            src = full
    else:
        raise SystemExit(f"Unexpected file type for {p}: {st.st_mode:o}")
    entries.append((p, i, src))

have = {p for p, _, _ in entries}
for p, u in sorted(up.items()):
    if p not in have and (u.ischr() or u.isblk() or u.isfifo()):
        i = tarfile.TarInfo("./" + p)
        i.type, i.mode, i.uid, i.gid, i.mtime = u.type, u.mode & 0o7777, u.uid, u.gid, u.mtime
        i.devmajor, i.devminor = u.devmajor, u.devminor
        i.uname = i.gname = ""
        entries.append((p, i, None))
entries.sort(key=lambda e: [os.fsencode(c) for c in e[0].split("/")] if e[0] else [])

h = hashlib.sha256()
for p, i, src in entries:
    if p == ID_FILE:
        continue
    h.update(f"{p}\0{i.type.decode()}\0{i.mode:o}\0{i.uid}:{i.gid}\0{i.linkname}\0{i.devmajor}:{i.devminor}\0".encode())
    if src:
        fh = hashlib.sha256()
        with open(src, "rb") as f:
            for b in iter(lambda: f.read(1 << 20), b""):
                fh.update(b)
        h.update(fh.digest())

image_id = f"{prefix}-{h.hexdigest()[:16]}"
idpath = os.path.join(stage, ID_FILE)
with open(idpath, "w") as f:
    f.write(image_id + "\n")
os.chmod(idpath, 0o644)
if ID_FILE not in have:
    i = tarfile.TarInfo("./" + ID_FILE)
    i.mode, i.mtime, i.uname, i.gname = 0o644, epoch, "", ""
    entries.append((ID_FILE, i, idpath))
    entries.sort(key=lambda e: [os.fsencode(c) for c in e[0].split("/")] if e[0] else [])
for p, i, src in entries:
    if p == ID_FILE:
        i.size = os.path.getsize(idpath)
        i.mode, i.uid, i.gid, i.mtime = 0o644, 0, 0, epoch

with tarfile.open(out, "w", format=tarfile.GNU_FORMAT) as t:
    for p, i, src in entries:
        if src:
            with open(src, "rb") as f:
                t.addfile(i, f)
        else:
            t.addfile(i)

print(image_id)
EOF
)"

echo "Image ID: ${IMAGE_ID}"
UUID="$(printf '%s' "${IMAGE_ID}" | sha256sum | sed -E 's/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*/\1-\2-4\3-8\4-\5/')"
EPOCH="$(python3 -c 'import sys, tarfile; print(max(m.mtime for m in tarfile.open(sys.argv[1])))' "${RAW_TAR}")"

# Resolve boot-critical files (including real targets of shared-library symlinks)
# and move them to the front of the tar stream.
BOOT_COUNT="$(python3 - "${STAGE}" "${RAW_TAR}" "${ORDERED_TAR}" "${BOOT_LIST}" <<'EOF'
import os, sys, tarfile

stage, src_tar, out_tar, boot_list_path = sys.argv[1:5]
candidates = [
    "etc/bash.bashrc",
    "etc/debconf.conf",
    "etc/debian_version",
    "etc/fstab",
    "etc/gai.conf",
    "etc/group",
    "etc/gshadow",
    "etc/host.conf",
    "etc/hostname",
    "etc/hosts",
    "etc/ld.so.cache",
    "etc/nsswitch.conf",
    "etc/passwd",
    "etc/profile",
    "etc/profile.d/kw-locale.sh",
    "etc/resolv.conf",
    "root/.bashrc",
    "root/.profile",
    "usr/bin/bash",
    "usr/bin/cat",
    "usr/bin/dash",
    "usr/bin/dircolors",
    "usr/bin/env",
    "usr/bin/id",
    "usr/bin/ls",
    "usr/bin/run-parts",
    "usr/bin/setsid",
    "usr/bin/tput",
    "usr/lib/aarch64-linux-gnu/gconv/gconv-modules.cache",
    "usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1",
    "usr/lib/aarch64-linux-gnu/libc.so.6",
    "usr/lib/aarch64-linux-gnu/libcap.so.2",
    "usr/lib/aarch64-linux-gnu/libpcre2-8.so.0",
    "usr/lib/aarch64-linux-gnu/libselinux.so.1",
    "usr/lib/aarch64-linux-gnu/libtinfo.so.6",
    "usr/lib/kw-distro",
    "usr/lib/kw-image",
    "usr/lib/locale/C.utf8/LC_ADDRESS",
    "usr/lib/locale/C.utf8/LC_COLLATE",
    "usr/lib/locale/C.utf8/LC_CTYPE",
    "usr/lib/locale/C.utf8/LC_IDENTIFICATION",
    "usr/lib/locale/C.utf8/LC_MEASUREMENT",
    "usr/lib/locale/C.utf8/LC_MESSAGES/SYS_LC_MESSAGES",
    "usr/lib/locale/C.utf8/LC_MONETARY",
    "usr/lib/locale/C.utf8/LC_NAME",
    "usr/lib/locale/C.utf8/LC_NUMERIC",
    "usr/lib/locale/C.utf8/LC_PAPER",
    "usr/lib/locale/C.utf8/LC_TELEPHONE",
    "usr/lib/locale/C.utf8/LC_TIME",
    "usr/lib/os-release",
    "usr/local/sbin/kw-init",
    "usr/share/terminfo/l/linux",
    "usr/share/terminfo/x/xterm-256color",
    "usr/share/zoneinfo/Etc/UTC",
]

def resolve_in_stage(rel):
    cur = rel
    for _ in range(8):
        full = os.path.join(stage, cur)
        if not os.path.lexists(full):
            return None
        if os.path.islink(full):
            target = os.readlink(full)
            if target.startswith("/"):
                cur = target.lstrip("/")
            else:
                cur = os.path.normpath(os.path.join(os.path.dirname(cur), target))
        else:
            return cur
    return None

resolved = []
seen = set()
for c in candidates:
    r = resolve_in_stage(c)
    if r and r not in seen:
        seen.add(r)
        resolved.append(r)

with tarfile.open(src_tar) as t, tarfile.open(out_tar, "w", format=tarfile.GNU_FORMAT) as o:
    members = t.getmembers()
    by_name = {m.name: m for m in members}
    front = []
    kept_paths = []
    for r in resolved:
        m = by_name.get("./" + r)
        if m is not None and m.isreg() and m.size > 0:
            front.append(m)
            kept_paths.append(r)
    moved = {id(m) for m in front}
    for m in front + [m for m in members if id(m) not in moved]:
        o.addfile(m, t.extractfile(m) if m.isreg() else None)

with open(boot_list_path, "w") as f:
    for p in kept_paths:
        f.write(p + "\n")

print(len(front))
EOF
)"

echo "Boot-ordered front files: ${BOOT_COUNT}"

OUT_TMP="${WORK_DIR}/kali.erofs"
MKFS_BASE=(
    "${EROFS_BIN}/mkfs.erofs"
    --quiet
    --tar=f
    -L kwroot
    -U "${UUID}"
    -T "${EPOCH}"
    --mkfs-time
    --preserve-mtime
    -zzstd,level=15
    -C131072
    -Efragments
    --sort=tar
    "--nofrag-first=${BOOT_COUNT}"
    --MZ
)

# First pass determines the exact number of metazone blocks needed at the front.
MZ_LOG="${WORK_DIR}/mz.log"
MZ_BLOCKS=0
if "${MKFS_BASE[@]}" --MZ-front=1 "${OUT_TMP}" "${ORDERED_TAR}" 2>"${MZ_LOG}"; then
    MZ_BLOCKS=1
else
    MZ_BLOCKS="$(sed -n 's/.*the metazone needs \([0-9]*\) blocks.*/\1/p' "${MZ_LOG}")"
    if [[ -z "${MZ_BLOCKS}" ]]; then
        cat "${MZ_LOG}" >&2
        exit 1
    fi
    rm -f "${OUT_TMP}"
    echo "Building EROFS with metazone at front (${MZ_BLOCKS} blocks)..."
    "${MKFS_BASE[@]}" "--MZ-front=${MZ_BLOCKS}" "${OUT_TMP}" "${ORDERED_TAR}"
fi

"${EROFS_BIN}/fsck.erofs" "${OUT_TMP}" >/dev/null

# Compute prefetch end (end of boot-ordered files + 256 KiB, rounded up to 1 MiB).
SIZE="$(stat -c %s "${OUT_TMP}")"
BOOT_END=0
while read -r p; do
    e="$("${EROFS_BIN}/dump.erofs" --path="/${p}" -e "${OUT_TMP}" 2>/dev/null | \
        awk -F'[|:]' -v mz="$(((MZ_BLOCKS + 1) * 4096))" '/^ *[0-9]+:/ { sub(/.*\.\./, "", $4); if ($4 + 0 > mz && $4 + 0 > e) e = $4 + 0 } END { print e + 0 }')"
    if [[ "${e}" != "0" ]]; then
        BOOT_END="${e}"
        break
    fi
done < <(tac "${BOOT_LIST}")

if [[ "${BOOT_END}" == "0" ]]; then
    PREFETCH="${SIZE}"
else
    PREFETCH="$(( (BOOT_END + 262144 + 1048575) / 1048576 * 1048576 ))"
    if [[ "${PREFETCH}" -gt "${SIZE}" ]]; then
        PREFETCH="${SIZE}"
    fi
fi

# Write KWDISTRO v1 header into the unused first 1024 bytes before the EROFS superblock.
python3 - "${OUT_TMP}" "${SIZE}" "${PREFETCH}" "kali" "${IMAGE_ID}" <<'EOF'
import struct, sys

img, size, prefetch, distro, image = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], sys.argv[5]
if len(distro.encode()) > 31 or len(image.encode()) > 63:
    sys.exit(f"Distro or image id too long for KWDISTRO header: {distro!r}, {image!r}")
head = struct.pack("<8sIIQQ32s64s", b"KWDISTRO", 1, 128, size, prefetch, distro.encode(), image.encode())
with open(img, "r+b") as f:
    if f.read(1024).strip(b"\0"):
        sys.exit(f"{img}: first 1024 bytes are not zeroed")
    f.seek(0)
    f.write(head)
EOF

"${EROFS_BIN}/fsck.erofs" "${OUT_TMP}" >/dev/null
install_atomic "${OUT_TMP}" "${OUT_PATH}"

echo "Built ${OUT_PATH}:"
ls -lh "${OUT_PATH}"
echo "SHA-256: $(sha256_file "${OUT_PATH}")"
echo "Prefetch: $((PREFETCH / 1048576)) MiB of $((SIZE / 1048576)) MiB"
