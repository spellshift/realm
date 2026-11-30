export const UNKERNEL_MODULE_PATH = "/wasm/unkernel/web.mjs";
export const UNKERNEL_KERNEL_PATH = "/wasm/unkernel/unkernel.wasm.gz";
export const UNKERNEL_DISTRO_PATH = "/wasm/unkernel/alpine.erofs";
export const DEFAULT_GHOST_MEMORY_MIB = 512;

export interface UnkernelSupportResult {
    ok: boolean;
    wasm: boolean;
    bigint: boolean;
    jspi: boolean;
    memory64?: boolean;
    problems: string[];
}

export type UnkernelPtyEnd =
    | { type: "exit"; code: number }
    | { type: "signal"; signal: number; coreDumped?: boolean }
    | { type: "closed" }
    | { type: "lost" };

export interface UnkernelPty {
    readonly pid?: number;
    readonly pts?: number;
    readonly cols: number;
    readonly rows: number;
    readonly exitCode?: number | null;
    readonly output: ReadableStream<Uint8Array>;
    write(data: Uint8Array | string): Promise<void>;
    resize(cols: number, rows: number, xpixel?: number, ypixel?: number): void;
    kill(signal?: string): void;
    close(): Promise<void>;
    readonly ended: Promise<UnkernelPtyEnd>;
}

export interface UnkernelSpawnOptions {
    cols?: number;
    rows?: number;
    term?: string;
}

export interface UnkernelInstance {
    mount(path: string, fs: UnkernelFs, opts: { readOnly: true; requestTimeout?: number }): Promise<UnkernelMountHandle>;
    spawn(
        file?: string,
        args?: readonly string[],
        opts?: UnkernelSpawnOptions
    ): Promise<UnkernelPty>;
    stop(res?: { code?: number; reason?: string }): Promise<unknown>;
    readonly exited?: Promise<unknown>;
}

export interface UnkernelMountHandle {
    unmount(opts?: { timeout?: number }): Promise<void>;
}

export interface UnkernelFs {
    getattr(path: string): Promise<{ type: "file" | "dir" | "symlink"; size: number; mode: number; uid: number; gid: number; ino: bigint; dev: bigint; nlink: bigint; mtimeMs: number; atimeMs: number; ctimeMs: number }>;
    readdir(path: string): Promise<Array<{ name: string; type: "file" | "dir" | "symlink"; ino: bigint; dev: bigint }>>;
    readlink(path: string): Promise<string>;
    open(path: string, opts: { read?: boolean; write?: boolean; truncate?: boolean; append?: boolean }): Promise<{ read(offset: number, count: number): Promise<Uint8Array>; getattr(): ReturnType<UnkernelFs["getattr"]>; close(): Promise<void> }>;
}

export type GhostBootProgress =
    | { stage: "worker"; jspi?: boolean }
    | {
          stage: "download";
          what?: "kernel" | "initrd";
          url?: string;
          loaded?: number;
          total?: number;
          done?: boolean;
      }
    | { stage: "compile" }
    | { stage: "compiled"; ms?: number; memory64?: boolean }
    | { stage: "memory"; [key: string]: unknown }
    | { stage: "instantiate" }
    | { stage: "start"; cmdline?: string };

export interface GhostNetSpec {
    kind: "net";
    backend: {
        kind: "wisp";
        servers: string;
    };
}

export type GhostKernelSource = string | Response | Uint8Array | ArrayBuffer | WebAssembly.Module;

export interface GhostCreateKernelConfig {
    worker: true;
    kernel: GhostKernelSource;
    distro: string;
    memoryMiB: number;
    net: GhostNetSpec;
    onProgress?: (progress: GhostBootProgress) => void;
    signal?: AbortSignal;
}

export interface UnkernelWebModule {
    checkSupport: () => Promise<UnkernelSupportResult>;
    createKernel: (opts: GhostCreateKernelConfig) => Promise<UnkernelInstance>;
}

export interface GhostBootOptions {
    portalId: number;
    memoryMiB?: number;
    onProgress?: (progress: GhostBootProgress) => void;
    signal?: AbortSignal;
    location?: Pick<Location, "protocol" | "host">;
}

export type UnkernelModuleLoader = () => Promise<UnkernelWebModule>;

type DecompressionStreamCtor = new (
    format: "gzip" | "deflate" | "deflate-raw"
) => TransformStream<Uint8Array, Uint8Array>;

function getDecompressionStream(): DecompressionStreamCtor | undefined {
    return (globalThis as unknown as { DecompressionStream?: DecompressionStreamCtor })
        .DecompressionStream;
}

function collectHeaderBytes(chunks: Uint8Array[], maxBytes: number): Uint8Array {
    const out = new Uint8Array(maxBytes);
    let offset = 0;
    for (const chunk of chunks) {
        for (let i = 0; i < chunk.length && offset < maxBytes; i++) {
            out[offset++] = chunk[i];
        }
    }
    return out.subarray(0, offset);
}

function detectKernelFormat(header: Uint8Array, url: string): "gzip" | "wasm" {
    if (header.length < 4) {
        throw new Error(
            `Invalid kernel asset ${url}: empty or truncated response (${header.length} bytes)`
        );
    }
    if (header[0] === 0x1f && header[1] === 0x8b) {
        return "gzip";
    }
    if (
        header[0] === 0x00 &&
        header[1] === 0x61 &&
        header[2] === 0x73 &&
        header[3] === 0x6d
    ) {
        return "wasm";
    }
    throw new Error(`Invalid kernel asset ${url}: expected gzip or WebAssembly magic bytes`);
}

function releaseReaderLock(reader: ReadableStreamDefaultReader<Uint8Array>): void {
    try {
        reader.releaseLock();
    } catch {
        return;
    }
}

export async function loadKernelSource(
    url: string = UNKERNEL_KERNEL_PATH,
    signal?: AbortSignal
): Promise<Response | Uint8Array> {
    const resp = await fetch(url, { cache: "no-cache", signal });
    if (!resp.ok) {
        throw new Error(`GET ${url} failed: ${resp.status} ${resp.statusText}`.trim());
    }

    const DecompressionStreamImpl = getDecompressionStream();

    if (resp.body && typeof resp.body.getReader === "function") {
        const reader = resp.body.getReader();
        const initialChunks: Uint8Array[] = [];
        let collectedBytes = 0;
        let initialDone = false;

        try {
            while (collectedBytes < 4) {
                const { value, done } = await reader.read();
                if (done) {
                    initialDone = true;
                    break;
                }
                if (value && value.byteLength > 0) {
                    initialChunks.push(value);
                    collectedBytes += value.byteLength;
                }
            }
        } catch (err) {
            void reader
                .cancel()
                .catch(() => {})
                .finally(() => releaseReaderLock(reader));
            throw err;
        }

        let format: "gzip" | "wasm";
        try {
            format = detectKernelFormat(collectHeaderBytes(initialChunks, 4), url);
        } catch (err) {
            void reader
                .cancel()
                .catch(() => {})
                .finally(() => releaseReaderLock(reader));
            throw err;
        }

        const isGzip = format === "gzip";
        if (isGzip && typeof DecompressionStreamImpl !== "function") {
            void reader
                .cancel()
                .catch(() => {})
                .finally(() => releaseReaderLock(reader));
            throw new Error(
                `Browser does not support DecompressionStream for gzipped kernel ${url}`
            );
        }

        let chunkIndex = 0;
        const rawStream = new ReadableStream<Uint8Array>({
            async pull(controller) {
                if (chunkIndex < initialChunks.length) {
                    controller.enqueue(initialChunks[chunkIndex++]);
                    return;
                }
                if (initialDone) {
                    releaseReaderLock(reader);
                    controller.close();
                    return;
                }
                try {
                    const { value, done } = await reader.read();
                    if (done) {
                        releaseReaderLock(reader);
                        controller.close();
                        return;
                    }
                    if (value && value.byteLength > 0) {
                        controller.enqueue(value);
                    }
                } catch (err) {
                    releaseReaderLock(reader);
                    throw err;
                }
            },
            cancel(reason) {
                return reader
                    .cancel(reason)
                    .catch(() => {})
                    .finally(() => releaseReaderLock(reader));
            },
        });

        const decodedStream = isGzip
            ? rawStream.pipeThrough(new DecompressionStreamImpl!("gzip"))
            : rawStream;

        return new Response(decodedStream, {
            status: 200,
            headers: { "Content-Type": "application/wasm" },
        });
    }

    const bytes = new Uint8Array(await resp.arrayBuffer());
    const format = detectKernelFormat(bytes.subarray(0, 4), url);
    if (format === "gzip") {
        if (typeof DecompressionStreamImpl !== "function") {
            throw new Error(
                `Browser does not support DecompressionStream for gzipped kernel ${url}`
            );
        }
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(bytes);
                controller.close();
            },
        }).pipeThrough(new DecompressionStreamImpl("gzip"));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }

    return bytes;
}

const defaultModuleLoader: UnkernelModuleLoader = async () => {
    const modulePath = UNKERNEL_MODULE_PATH;
    return (await import(
        /* @vite-ignore */ /* webpackIgnore: true */ modulePath
    )) as UnkernelWebModule;
};

let moduleLoader: UnkernelModuleLoader = defaultModuleLoader;
let cachedModulePromise: Promise<UnkernelWebModule> | null = null;

export function setUnkernelModuleLoader(loader: UnkernelModuleLoader | null): void {
    moduleLoader = loader ?? defaultModuleLoader;
    cachedModulePromise = null;
}

export function loadUnkernelModule(): Promise<UnkernelWebModule> {
    if (!cachedModulePromise) {
        cachedModulePromise = moduleLoader().catch((err) => {
            cachedModulePromise = null;
            throw err;
        });
    }
    return cachedModulePromise;
}

export function buildWispUrl(
    portalId: number,
    loc?: Pick<Location, "protocol" | "host">
): string {
    const encodedId = encodeURIComponent(String(portalId));
    const activeLoc = loc ?? (typeof window !== "undefined" ? window.location : undefined);
    const scheme = activeLoc?.protocol === "https:" ? "wss" : "ws";
    const host = activeLoc?.host || "localhost";
    return `${scheme}://${host}/portals/wisp/ws?portal_id=${encodedId}`;
}

export async function checkGhostSupport(): Promise<UnkernelSupportResult> {
    const mod = await loadUnkernelModule();
    return mod.checkSupport();
}

export async function createGhostKernel(
    opts: GhostBootOptions
): Promise<UnkernelInstance> {
    const [mod, kernel] = await Promise.all([
        loadUnkernelModule(),
        loadKernelSource(UNKERNEL_KERNEL_PATH, opts.signal),
    ]);
    const wispUrl = buildWispUrl(opts.portalId, opts.location);

    const net: GhostNetSpec = {
        kind: "net",
        backend: {
            kind: "wisp",
            servers: wispUrl,
        },
    };

    const config: GhostCreateKernelConfig = {
        worker: true,
        kernel,
        distro: UNKERNEL_DISTRO_PATH,
        memoryMiB: opts.memoryMiB ?? DEFAULT_GHOST_MEMORY_MIB,
        net,
    };

    if (opts.onProgress) {
        config.onProgress = opts.onProgress;
    }
    if (opts.signal) {
        config.signal = opts.signal;
    }

    return mod.createKernel(config);
}
