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
    spawn(
        file?: string,
        args?: readonly string[],
        opts?: UnkernelSpawnOptions
    ): Promise<UnkernelPty>;
    stop(res?: { code?: number; reason?: string }): Promise<unknown>;
    readonly exited?: Promise<unknown>;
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

export interface GhostCreateKernelConfig {
    worker: true;
    kernel: string;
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

const defaultModuleLoader: UnkernelModuleLoader = async () => {
    const modulePath = UNKERNEL_MODULE_PATH;
    return import(/* @vite-ignore */ /* webpackIgnore: true */ modulePath) as Promise<UnkernelWebModule>;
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
    if (loc) {
        const scheme = loc.protocol === "https:" ? "wss" : "ws";
        return `${scheme}://${loc.host}/portals/wisp/ws?portal_id=${encodedId}`;
    }

    const apiEndpoint =
        typeof process !== "undefined" ? process.env?.REACT_APP_API_ENDPOINT?.trim() : "";
    if (apiEndpoint) {
        try {
            const parsed = new URL(apiEndpoint);
            const scheme = parsed.protocol === "https:" ? "wss" : "ws";
            return `${scheme}://${parsed.host}/portals/wisp/ws?portal_id=${encodedId}`;
        } catch {
        }
    }

    const activeLoc = typeof window !== "undefined" ? window.location : undefined;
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
    const mod = await loadUnkernelModule();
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
        kernel: UNKERNEL_KERNEL_PATH,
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
