import type { UnkernelFs } from "./unkernel-adapter";

const MAX_UINT64 = (BigInt(1) << BigInt(64)) - BigInt(1);
const REQUEST_TIMEOUT_MS = 15_000;
/** Budget for the initial GETATTR "/" probe before mounting /host. */
export const FS_PROBE_TIMEOUT_MS = 10_000;
/** Total budget for one guest-visible FS operation (all pages/chunks). */
export const FS_OPERATION_DEADLINE_MS = 30_000;
/** 9p request timeout; must stay comfortably above FS_OPERATION_DEADLINE_MS. */
export const FS_NINEP_REQUEST_TIMEOUT_MS = 60_000;
const READDIR_PAGE_SIZES = [128, 64, 32, 16, 8, 4, 2, 1];
const MAX_READDIR_ENTRIES = 1_000_000;
const HOST_MOUNT = "/host";
const ERRORS = new Set(["ENOENT", "EACCES", "ENOTDIR", "EISDIR", "EINVAL", "EIO", "ENOTSUP", "ELOOP", "ENAMETOOLONG"]);
const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

export class PortalFsError extends Error {
    readonly code: string;
    constructor(code: string, message?: string) {
        super(message ? `${code}: ${message}` : code);
        this.name = "FsError";
        this.code = code;
    }
}

function fail(message: string): never { throw new PortalFsError("EIO", message); }
function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("malformed FS response");
    return value as Record<string, unknown>;
}
function uint64(value: unknown): bigint {
    if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) fail("invalid decimal field");
    const n = BigInt(value);
    if (n > MAX_UINT64) fail("decimal field exceeds uint64");
    return n;
}
function number(value: unknown, max = 0xffffffff): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) fail("invalid numeric field");
    return value;
}
function base64(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + 8192)));
    return btoa(binary);
}
function bytes(value: unknown): Uint8Array {
    if (value === undefined) return new Uint8Array();
    if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) fail("invalid base64 field");
    try {
        const decoded = atob(value);
        const out = Uint8Array.from(decoded, ch => ch.charCodeAt(0));
        if (base64(out) !== value) fail("noncanonical base64 field");
        return out;
    } catch { return fail("invalid base64 field"); }
}
function pathBytes(path: string | Uint8Array): Uint8Array {
    const raw = typeof path === "string" ? utf8.encode(path) : path;
    if (!raw.length || raw[0] !== 47 || raw.length > 4095 || raw.includes(0)) throw new PortalFsError("EINVAL", "invalid absolute path");
    return raw;
}
function safeSize(value: bigint): number {
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new PortalFsError("EOVERFLOW", "metadata size cannot be represented by the SDK");
    return Number(value);
}
function signedMs(sec: unknown, nsec: unknown): number {
    if (typeof sec !== "string" || !/^(0|-?[1-9][0-9]*)$/.test(sec)) fail("invalid timestamp");
    const ns = number(nsec, 999999999);
    const ms = Number(BigInt(sec)) * 1000 + ns / 1e6;
    if (!Number.isSafeInteger(Math.trunc(ms))) throw new PortalFsError("EOVERFLOW", "timestamp cannot be represented by the SDK");
    return ms;
}
export function convertMetadata(value: unknown) {
    const m = object(value);
    const type = ({ REGULAR: "file", DIRECTORY: "dir", SYMLINK: "symlink" } as Record<string, "file" | "dir" | "symlink">)[String(m.type)];
    if (!type) fail("invalid file type");
    return {
        type,
        size: safeSize(uint64(m.size)),
        mode: number(m.mode) & 0xfff,
        uid: number(m.uid), gid: number(m.gid),
        ino: uint64(m.inode), nlink: uint64(m.nlink), dev: uint64(m.dev),
        mtimeMs: signedMs(m.mtimeSec, m.mtimeNsec),
        atimeMs: signedMs(m.atimeSec, m.atimeNsec),
        ctimeMs: signedMs(m.ctimeSec, m.ctimeNsec),
    };
}
function utf8String(raw: Uint8Array): string {
    try { return strictUtf8.decode(raw); }
    catch { throw new PortalFsError("EILSEQ", "host name is not UTF-8"); }
}
/**
 * Resolves a relative symlink target against `linkPath`'s own textual depth
 * (host-root-relative, e.g. "/a/b/link"). If the target's ".." components
 * never need to climb past that depth, the ORIGINAL target string is
 * returned unchanged so the guest kernel resolves it itself exactly as it
 * would any other relative symlink. Only when this lexical walk would climb
 * above the host root is the target clamped into an absolute host-rooted
 * path instead (host-root-relative; the caller adds the "/host" prefix).
 *
 * This lexical walk is necessarily approximate: `linkPath` is the request
 * path as given, not a fully resolved real path, so if an ancestor
 * directory component of `linkPath` is itself a symlink elsewhere on the
 * host (e.g. `/linkdir/sub/ln` where `/linkdir` -> `/real/a`), the target's
 * true depth after following that ancestor can differ from what this walk
 * sees. We do not attempt ancestor-symlink resolution here — that needs
 * extra round trips this SDK does not make — so the only guarantee is that
 * a target can never be used to walk outside the host root; preserving the
 * original string whenever this walk allows it keeps the common case
 * exactly POSIX-faithful (unresolved, left to the guest) and limits the
 * approximation to genuine overflow targets.
 */
function resolveRelativeSymlinkTarget(linkPath: string, target: string): string {
    const dirParts = linkPath.split("/").slice(0, -1).filter(Boolean);
    let overflowed = false;
    for (const part of target.split("/")) {
        if (part === "" || part === ".") continue;
        if (part === "..") {
            if (dirParts.length) dirParts.pop();
            else overflowed = true;
            continue;
        }
        dirParts.push(part);
    }
    return overflowed ? "/" + dirParts.join("/") : target;
}
type Op = "GETATTR" | "READDIR" | "READLINK" | "READ";
interface Pending { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; operation: Op; }

export class PortalFsClient {
    readonly socket: WebSocket;
    readonly ready: Promise<string>;
    actualPortalId: string | null = null;
    private nextId = BigInt(1);
    private pending = new Map<string, Pending>();
    private closed = false;
    private readyResolve!: (id: string) => void;
    private readyReject!: (error: Error) => void;
    private readyTimer: ReturnType<typeof setTimeout>;
    private signal?: AbortSignal;

    constructor(portalId: number, options: { location?: Pick<Location, "protocol" | "host">; signal?: AbortSignal; timeoutMs?: number; socketFactory?: (url: string) => WebSocket } = {}) {
        const loc = options.location ?? window.location;
        const url = `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/portals/fs/ws?portal_id=${encodeURIComponent(String(portalId))}`;
        this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
        this.signal = options.signal;
        this.ready = new Promise((resolve, reject) => { this.readyResolve = resolve; this.readyReject = reject; });
        this.readyTimer = setTimeout(() => this.close(new PortalFsError("EIO", "FS hello timed out")), this.timeoutMs);
        this.socket = options.socketFactory ? options.socketFactory(url) : new WebSocket(url);
        this.socket.addEventListener("message", this.onMessage);
        this.socket.addEventListener("close", this.onClose);
        this.socket.addEventListener("error", this.onError);
        this.signal?.addEventListener("abort", this.onAbort, { once: true });
        if (this.signal?.aborted) this.close(new PortalFsError("EIO", "FS session aborted"));
    }
    private readonly timeoutMs: number;
    private onAbort = () => this.close(new PortalFsError("EIO", "FS session aborted"));
    private onClose = () => this.close(new PortalFsError("EIO", "FS socket closed"));
    private onError = () => this.close(new PortalFsError("EIO", "FS socket error"));
    private onMessage = (event: MessageEvent) => {
        let frame: Record<string, unknown>;
        try { if (typeof event.data !== "string") fail("non-text FS frame"); frame = object(JSON.parse(event.data)); }
        catch { this.close(new PortalFsError("EIO", "malformed FS frame")); return; }
        if (!this.actualPortalId) {
            try {
                if (frame.type !== "hello") fail("expected FS hello");
                const id = uint64(frame.portalId);
                if (id === BigInt(0)) fail("invalid portal ID");
                this.actualPortalId = String(id);
                clearTimeout(this.readyTimer);
                this.readyResolve(this.actualPortalId);
            } catch { this.close(new PortalFsError("EIO", "invalid FS hello")); }
            return;
        }
        if (frame.type === "closed") { this.close(new PortalFsError("EIO", String(frame.reason ?? "portal closed"))); return; }
        if (frame.type === "hello") { this.close(new PortalFsError("EIO", "duplicate FS hello")); return; }
        let id: string;
        try { id = String(uint64(frame.requestId)); } catch { this.close(new PortalFsError("EIO", "invalid FS response ID")); return; }
        const pending = this.pending.get(id);
        if (!pending) return; // Late response after a timed-out request.
        this.pending.delete(id);
        clearTimeout(pending.timer);
        if (frame.type === "error") {
            const code = typeof frame.error === "string" && ERRORS.has(frame.error) ? frame.error : "EIO";
            pending.reject(new PortalFsError(code, String(frame.message ?? "FS request rejected")));
            return;
        }
        try {
            if (frame.type !== undefined || typeof frame.error !== "string") fail("invalid FS response");
            if (frame.error !== "UNSPECIFIED") {
                pending.reject(new PortalFsError(ERRORS.has(frame.error) ? frame.error : "EIO"));
                return;
            }
            if (typeof frame.nextOffset !== "string" || typeof frame.eof !== "boolean") fail("missing FS response fields");
            uint64(frame.nextOffset);
            switch (pending.operation) {
                case "GETATTR": convertMetadata(frame.metadata); break;
                case "READDIR":
                    if (frame.entries !== undefined && !Array.isArray(frame.entries)) fail("invalid entries");
                    for (const e of (frame.entries ?? []) as unknown[]) { const ent = object(e); bytes(ent.name); if (object(ent.metadata).type !== "OTHER") convertMetadata(ent.metadata); }
                    break;
                case "READLINK": bytes(frame.linkTarget); break;
                case "READ": bytes(frame.data); break;
            }
            pending.resolve(frame);
        } catch (err) { pending.reject(err as Error); }
    };
    async request(operation: Op, path: string | Uint8Array, offset = BigInt(0), size?: number, deadline?: number): Promise<Record<string, unknown>> {
        await this.ready;
        const budget = deadline === undefined ? this.timeoutMs : Math.min(this.timeoutMs, deadline - Date.now());
        if (budget <= 0) throw new PortalFsError("EIO", `${operation} exceeded operation deadline`);
        if (this.closed) throw new PortalFsError("EIO", "FS socket closed");
        if (offset < 0 || offset > MAX_UINT64) throw new PortalFsError("EINVAL", "invalid offset");
        if ((operation === "READ" && (!Number.isInteger(size) || !size || size > 65536)) || (operation === "READDIR" && (!Number.isInteger(size) || !size || size > 256))) throw new PortalFsError("EINVAL", "invalid page size");
        if ((operation === "GETATTR" || operation === "READLINK") && (offset !== BigInt(0) || size !== undefined)) throw new PortalFsError("EINVAL", "unexpected offset or size");
        if (this.nextId > MAX_UINT64) throw new PortalFsError("EIO", "FS request IDs exhausted");
        const id = String(this.nextId++);
        const wire = { requestId: id, operation, path: base64(pathBytes(path)), offset: String(offset), ...(size === undefined ? {} : { size }) };
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { this.pending.delete(id); reject(new PortalFsError("EIO", `${operation} timed out`)); }, budget);
            this.pending.set(id, { resolve, reject, timer, operation });
            try { this.socket.send(JSON.stringify(wire)); }
            catch { this.pending.delete(id); clearTimeout(timer); reject(new PortalFsError("EIO", "FS send failed")); }
        });
    }
    close(reason: Error = new PortalFsError("EIO", "FS session closed")) {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(this.readyTimer);
        this.readyReject(reason);
        for (const pending of Array.from(this.pending.values())) { clearTimeout(pending.timer); pending.reject(reason); }
        this.pending.clear();
        this.signal?.removeEventListener("abort", this.onAbort);
        this.socket.removeEventListener("message", this.onMessage);
        this.socket.removeEventListener("close", this.onClose);
        this.socket.removeEventListener("error", this.onError);
        this.socket.close();
    }
}

export class PortalHostFs implements UnkernelFs {
    lastError: Error | null = null;
    constructor(private readonly client: PortalFsClient) {}
    private async track<T>(op: () => Promise<T>): Promise<T> {
        try {
            const result = await op();
            this.lastError = null;
            return result;
        } catch (err) {
            this.lastError = err instanceof Error ? err : new Error(String(err));
            throw err;
        }
    }
    /**
     * Probes the remote agent's host root before invoking vm.mount("/host").
     * Tavern sends its WebSocket hello before contacting imix, so without an
     * explicit probe an older or non-Unix agent only fails inside 9P Tattach,
     * where Linux collapses the error to an opaque "I/O error" and leaves an
     * empty /host mountpoint directory behind.
     */
    async probe(timeoutMs = FS_PROBE_TIMEOUT_MS) {
        const deadline = Date.now() + timeoutMs;
        let meta: ReturnType<typeof convertMetadata>;
        try {
            meta = convertMetadata((await this.client.request("GETATTR", "/", BigInt(0), undefined, deadline)).metadata);
        } catch (err) {
            const e = err as Partial<PortalFsError>;
            if (e?.code === "ENOTSUP") {
                throw new PortalFsError("ENOTSUP", "remote agent does not support host filesystem mounting");
            }
            if (e?.code === "EIO" && typeof e.message === "string" && /timed out|deadline/i.test(e.message)) {
                throw new PortalFsError("ETIMEDOUT", "remote agent did not respond to host filesystem probe (agent may predate portal FS support)");
            }
            throw err;
        }
        if (meta.type !== "dir") {
            throw new PortalFsError("ENOTDIR", "remote host root is not a directory");
        }
        return meta;
    }
    async getattr(path: string) { return this.track(async () => convertMetadata((await this.client.request("GETATTR", path)).metadata)); }
    /**
     * Lists a host directory. Entries the SDK cannot represent are omitted
     * rather than misreported: non-UTF-8 names and special files (devices,
     * sockets, FIFOs; wire type OTHER). The page size shrinks on a bridge
     * "response too large" EIO, and the whole listing is bounded by
     * FS_OPERATION_DEADLINE_MS so the 9p request timeout cannot expire first.
     */
    async readdir(path: string) {
        const deadline = Date.now() + FS_OPERATION_DEADLINE_MS;
        const entries: Array<{ name: string; type: "file" | "dir" | "symlink"; ino: bigint; dev: bigint }> = [];
        let offset = BigInt(0);
        let sizeIdx = 0;
        let scanned = 0;
        const seen = new Set<string>();
        while (true) {
            let response: Record<string, unknown>;
            try {
                response = await this.client.request("READDIR", path, offset, READDIR_PAGE_SIZES[sizeIdx], deadline);
            } catch (err) {
                const e = err as PortalFsError;
                if (e.code === "EIO" && /response too large/.test(e.message) && sizeIdx < READDIR_PAGE_SIZES.length - 1) { sizeIdx++; continue; }
                throw err;
            }
            for (const raw of (response.entries ?? []) as unknown[]) {
                if (++scanned > MAX_READDIR_ENTRIES) fail("directory too large");
                const entry = object(raw);
                const rawName = bytes(entry.name);
                let name: string;
                try { name = utf8String(rawName); } catch { continue; }
                if (!name || name.includes("/") || name.includes("\0")) fail("invalid directory name");
                if (object(entry.metadata).type === "OTHER") continue;
                const meta = convertMetadata(entry.metadata);
                entries.push({ name, type: meta.type, ino: meta.ino, dev: meta.dev });
            }
            if (response.eof) return entries;
            const next = uint64(response.nextOffset);
            if (next <= offset || seen.has(String(next))) fail("directory paging did not advance");
            seen.add(String(next));
            offset = next;
        }
    }
    /**
     * Absolute host targets are rewritten into absolute `/host`-rooted
     * guest paths. A relative target is left unchanged UNLESS a lexical
     * walk against `path`'s own textual depth shows it would climb above
     * the host root — only then is it clamped into an absolute `/host`
     * path instead of being handed to the guest unresolved: the guest
     * kernel has no notion that `/host` is a boundary, so an unresolved
     * `../../../etc/shadow`-style target on a link a few levels deep under
     * `/host` would walk the guest's own view straight out of the mount.
     * See {@link resolveRelativeSymlinkTarget} for why this lexical check
     * (and therefore the "unchanged" case) is approximate when an ancestor
     * directory of `path` is itself a symlink elsewhere on the host.
     */
    async readlink(path: string) {
        const raw = bytes((await this.client.request("READLINK", path)).linkTarget);
        if (!raw.length) fail("empty readlink target");
        const target = utf8String(raw);
        if (target.includes("\0")) fail("invalid readlink target");
        if (target.startsWith("/")) return HOST_MOUNT + target;
        const resolved = resolveRelativeSymlinkTarget(path, target);
        return resolved === target ? target : HOST_MOUNT + resolved;
    }
    async open(path: string, opts: { read?: boolean; write?: boolean; truncate?: boolean; append?: boolean }) {
        if (opts.write || opts.truncate || opts.append) throw new PortalFsError("EROFS");
        const meta = await this.getattr(path);
        if (meta.type !== "file") throw new PortalFsError(meta.type === "dir" ? "EISDIR" : "ELOOP");
        return {
            read: async (offset: number, count: number) => {
                if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(count) || count < 0) throw new PortalFsError("EINVAL");
                if (count === 0) return new Uint8Array();
                const deadline = Date.now() + FS_OPERATION_DEADLINE_MS;
                const chunks: Uint8Array[] = [];
                let pos = BigInt(offset), remaining = count;
                while (remaining > 0) {
                    const size = Math.min(remaining, 65536);
                    const data = bytes((await this.client.request("READ", path, pos, size, deadline)).data);
                    if (data.length > size) fail("READ response exceeds request size");
                    chunks.push(data); remaining -= data.length; pos += BigInt(data.length);
                    if (data.length < size) break;
                }
                const out = new Uint8Array(count - remaining);
                let at = 0;
                for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
                return out;
            },
            getattr: () => this.getattr(path),
            close: async () => {},
        };
    }
}
