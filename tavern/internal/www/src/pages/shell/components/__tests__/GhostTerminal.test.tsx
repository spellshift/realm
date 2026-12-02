import React from "react";
import { gzipSync } from "zlib";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import {
    GhostCreateKernelConfig,
    UNKERNEL_KERNEL_PATH,
    UnkernelInstance,
    UnkernelPty,
    UnkernelPtyEnd,
    UnkernelSupportResult,
    setUnkernelModuleLoader,
} from "../../../../lib/unkernel-adapter";
import GhostTerminal from "../GhostTerminal";

interface MockTerminalRecord {
    cols: number;
    rows: number;
    options: Record<string, unknown>;
    writes: string[];
    disposed: boolean;
    focused: boolean;
    emitData: (data: string) => void;
    emitResize: (cols: number, rows: number) => void;
    fitCalls: number;
}

const terminalRecords: MockTerminalRecord[] = [];
const SAMPLE_WASM_BYTES = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const SAMPLE_WASM_GZ_BYTES = new Uint8Array(gzipSync(SAMPLE_WASM_BYTES));

vi.mock("@xterm/xterm", () => {
    class MockTerminal {
        cols = 80;
        rows = 24;
        options: Record<string, unknown>;
        buffer = { active: { type: "normal", baseY: 0, cursorY: 0, getLine: () => undefined } };
        parser = { registerCsiHandler: vi.fn() };
        private dataListeners: Array<(data: string) => void> = [];
        private resizeListeners: Array<(dims: { cols: number; rows: number }) => void> = [];
        private record: MockTerminalRecord;

        constructor(opts: Record<string, unknown> = {}) {
            this.options = { ...opts };
            const record: MockTerminalRecord = {
                cols: this.cols,
                rows: this.rows,
                options: this.options,
                writes: [],
                disposed: false,
                focused: false,
                fitCalls: 0,
                emitData: (data: string) => {
                    for (const listener of this.dataListeners) {
                        listener(data);
                    }
                },
                emitResize: (cols: number, rows: number) => {
                    this.cols = cols;
                    this.rows = rows;
                    record.cols = cols;
                    record.rows = rows;
                    for (const listener of this.resizeListeners) {
                        listener({ cols, rows });
                    }
                },
            };
            this.record = record;
            terminalRecords.push(record);
        }

        loadAddon(addon: { _attachRecord?: (record: MockTerminalRecord) => void }) {
            addon._attachRecord?.(this.record);
        }

        open(el: HTMLElement) {
            el.setAttribute("data-xterm-mounted", "true");
        }

        attachCustomKeyEventHandler = vi.fn();

        write(data: string | Uint8Array) {
            const text =
                typeof data === "string" ? data : new TextDecoder().decode(data);
            this.record.writes.push(text);
        }

        onData(listener: (data: string) => void) {
            this.dataListeners.push(listener);
            return {
                dispose: () => {
                    this.dataListeners = this.dataListeners.filter((l) => l !== listener);
                },
            };
        }

        onResize(listener: (dims: { cols: number; rows: number }) => void) {
            this.resizeListeners.push(listener);
            return {
                dispose: () => {
                    this.resizeListeners = this.resizeListeners.filter((l) => l !== listener);
                },
            };
        }

        refresh = vi.fn();

        focus() {
            this.record.focused = true;
        }

        dispose() {
            this.record.disposed = true;
        }
    }

    return { Terminal: MockTerminal };
});

const fsMock = vi.hoisted(() => ({
    clients: [] as Array<{ close: ReturnType<typeof vi.fn> }>,
    readyFactory: null as null | (() => Promise<string>),
    probeFactory: null as null | (() => Promise<unknown>),
    lastError: null as Error | null,
}));

vi.mock("../../../../lib/portal-fs", () => ({
    FS_NINEP_REQUEST_TIMEOUT_MS: 60_000,
    PortalFsClient: class {
        ready = fsMock.readyFactory ? fsMock.readyFactory() : Promise.resolve("42");
        close = vi.fn();
        constructor() { fsMock.clients.push(this); }
    },
    PortalHostFs: class {
        get lastError() { return fsMock.lastError; }
        probe = vi.fn(() => (fsMock.probeFactory ? fsMock.probeFactory() : Promise.resolve({ type: "dir" })));
    },
}));

vi.mock("xterm-addon-fit", () => {
    class MockFitAddon {
        private record: MockTerminalRecord | null = null;

        _attachRecord(record: MockTerminalRecord) {
            this.record = record;
        }

        fit() {
            if (this.record) {
                this.record.fitCalls += 1;
            }
        }
    }

    return { FitAddon: MockFitAddon };
});

function createMockPtyFixture(cols = 80, rows = 24) {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let resolveEnded!: (end: UnkernelPtyEnd) => void;
    const ended = new Promise<UnkernelPtyEnd>((resolve) => {
        resolveEnded = resolve;
    });

    const output = new ReadableStream<Uint8Array>({
        start(ctrl) {
            controller = ctrl;
        },
    });

    const writeSpy = vi.fn(async (_data: Uint8Array | string) => {});
    const resizeSpy = vi.fn((_cols: number, _rows: number) => {});
    const killSpy = vi.fn((_signal?: string) => {});
    const closeSpy = vi.fn(async () => {});

    const pty: UnkernelPty = {
        cols,
        rows,
        output,
        write: writeSpy,
        resize: resizeSpy,
        kill: killSpy,
        close: closeSpy,
        ended,
    };

    const encoder = new TextEncoder();

    return {
        pty,
        pushOutput: (text: string) => {
            controller.enqueue(encoder.encode(text));
        },
        finish: (end: UnkernelPtyEnd) => {
            try {
                controller.close();
            } catch {
                return;
            }
            resolveEnded(end);
        },
        writeSpy,
        resizeSpy,
        killSpy,
        closeSpy,
    };
}

function createGzipKernelResponse(): Response {
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(SAMPLE_WASM_GZ_BYTES);
            controller.close();
        },
    });
    return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "application/octet-stream" },
    });
}

beforeAll(() => {
    if (typeof globalThis.ResizeObserver === "undefined") {
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as unknown as typeof ResizeObserver;
    }
});

describe("GhostTerminal integration", () => {
    const mockKernelFetch = () =>
        vi.spyOn(globalThis, "fetch").mockImplementation(async () => createGzipKernelResponse());
    let fetchSpy: ReturnType<typeof mockKernelFetch>;

    beforeEach(() => {
        fsMock.clients.length = 0;
        fsMock.readyFactory = null;
        fsMock.probeFactory = null;
        fsMock.lastError = null;
        terminalRecords.length = 0;
        setUnkernelModuleLoader(null);
        fetchSpy = mockKernelFetch();
    });

    afterEach(() => {
        setUnkernelModuleLoader(null);
        vi.restoreAllMocks();
    });

    it("decompresses unkernel.wasm.gz and boots unkernel in UP worker mode with strictly portal-only Wisp networking", async () => {
        const ptyFixture = createMockPtyFixture();
        const createKernelSpy = vi.fn(
            async (_opts: GhostCreateKernelConfig): Promise<UnkernelInstance> => ({
                mount: async () => ({ unmount: async () => {} }),
                spawn: vi.fn(async () => ptyFixture.pty),
                stop: vi.fn(async () => ({ code: 0, kind: "stopped", reason: "unmounted" })),
            })
        );
        const checkSupportSpy = vi.fn(
            async (): Promise<UnkernelSupportResult> => ({
                ok: true,
                wasm: true,
                bigint: true,
                jspi: true,
                problems: [],
            })
        );

        setUnkernelModuleLoader(async () => ({
            checkSupport: checkSupportSpy,
            createKernel: createKernelSpy,
        }));

        const { unmount } = render(<GhostTerminal portalId={42} isActive={true} />);

        await waitFor(() => {
            expect(createKernelSpy).toHaveBeenCalledTimes(1);
        });

        expect(fetchSpy).toHaveBeenCalledWith(
            UNKERNEL_KERNEL_PATH,
            expect.objectContaining({ cache: "no-cache" })
        );

        const passedConfig = createKernelSpy.mock.calls[0][0];
        const expectedScheme = window.location.protocol === "https:" ? "wss" : "ws";
        const expectedWispUrl = `${expectedScheme}://${window.location.host}/portals/wisp/ws?portal_id=42`;

        expect(passedConfig.worker).toBe(true);
        expect(passedConfig.kernel).toBeInstanceOf(Response);
        const kernelResp = passedConfig.kernel as Response;
        expect(kernelResp.headers.get("content-type")).toBe("application/wasm");
        const decompressed = new Uint8Array(await kernelResp.arrayBuffer());
        expect(Array.from(decompressed)).toEqual(Array.from(SAMPLE_WASM_BYTES));

        expect(passedConfig.distro).toBe("/wasm/unkernel/kali.erofs");
        expect(passedConfig.memoryMiB).toBe(512);
        expect(passedConfig.net).toEqual({
            kind: "net",
            backend: {
                kind: "wisp",
                servers: expectedWispUrl,
            },
        });
        expect("routes" in passedConfig.net.backend).toBe(false);
        expect("fetchRoutes" in passedConfig.net.backend).toBe(false);

        unmount();
    });

    it("spawns /bin/bash -l PTY, pipes I/O and resize events, transitions status, and stops VM on unmount", async () => {
        const ptyFixture = createMockPtyFixture();
        const spawnSpy = vi.fn(async () => ptyFixture.pty);
        const unmountSpy = vi.fn(async () => {});
        const mountSpy = vi.fn(async () => ({ unmount: unmountSpy }));
        const stopSpy = vi.fn(async () => ({ code: 0, kind: "stopped", reason: "unmounted" }));

        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({
                ok: true,
                wasm: true,
                bigint: true,
                jspi: true,
                problems: [],
            }),
            createKernel: async (opts) => {
                opts.onProgress?.({ stage: "start", cmdline: "console=hvc0" });
                return {
                    mount: mountSpy,
                    spawn: spawnSpy,
                    stop: stopSpy,
                };
            },
        }));

        const statuses: string[] = [];
        const { unmount } = render(
            <GhostTerminal
                portalId={42}
                isActive={true}
                onStatusChange={(s) => statuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(spawnSpy).toHaveBeenCalledWith("/bin/bash", ["-l"], { cols: 80, rows: 24 });
        });
        expect(mountSpy).toHaveBeenCalledWith("/host", expect.anything(), { readOnly: true, requestTimeout: 60_000 });
        expect(mountSpy.mock.invocationCallOrder[0]).toBeLessThan(spawnSpy.mock.invocationCallOrder[0]);

        await waitFor(() => {
            expect(statuses).toEqual(["connecting", "connected"]);
        });

        const term = terminalRecords[0];
        expect(term).toBeDefined();

        act(() => {
            ptyFixture.pushOutput("root@kali:~# ");
        });

        await waitFor(() => {
            expect(term.writes.join("")).toContain("root@kali:~# ");
        });

        act(() => {
            term.emitData("id\r");
        });
        expect(ptyFixture.writeSpy).toHaveBeenCalledWith("id\r");

        act(() => {
            term.emitResize(120, 40);
        });
        expect(ptyFixture.resizeSpy).toHaveBeenCalledWith(120, 40);

        unmount();

        expect(ptyFixture.killSpy).toHaveBeenCalled();
        expect(stopSpy).toHaveBeenCalledTimes(1);
        expect(unmountSpy).toHaveBeenCalledTimes(1);
        expect(fsMock.clients).toHaveLength(1);
        expect(fsMock.clients[0].close).toHaveBeenCalled();
        expect(term.disposed).toBe(true);
    });

    it("still spawns a shell and reaches connected when /host mount fails", async () => {
        // A non-Unix imix agent answers every FS request with ENOTSUP, which
        // surfaces as a vm.mount rejection. The /host mount is a convenience,
        // not a shell dependency, so this must warn and continue rather than
        // abort the whole boot.
        const ptyFixture = createMockPtyFixture();
        const spawnSpy = vi.fn(async () => ptyFixture.pty);
        const stopSpy = vi.fn(async () => ({}));
        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({ ok: true, wasm: true, bigint: true, jspi: true, problems: [] }),
            createKernel: async () => ({
                mount: async () => { throw new Error("mount unavailable"); },
                spawn: spawnSpy,
                stop: stopSpy,
            }),
        }));
        const statuses: string[] = [];
        render(<GhostTerminal portalId={42} onStatusChange={s => statuses.push(s)} />);
        await waitFor(() => expect(spawnSpy).toHaveBeenCalledWith("/bin/bash", ["-l"], { cols: 80, rows: 24 }));
        await waitFor(() => expect(statuses).toContain("connected"));
        expect(stopSpy).not.toHaveBeenCalled();
        expect(terminalRecords[0].writes.join("")).toContain("mount unavailable");
        expect(terminalRecords[0].writes.join("")).toContain("continuing without /host");
        // The broken FS client must still be released even though the shell continues.
        expect(fsMock.clients[0].close).toHaveBeenCalled();
    });

    it("still spawns a shell and reaches connected when the FS hello is rejected", async () => {
        // An older imix agent built before the FS protocol existed never
        // answers an FS request at all; the browser-side symptom is the
        // bridge's own hello/ready wait timing out. That must not abort the
        // whole boot either.
        fsMock.readyFactory = () => Promise.reject(new Error("FS hello timed out"));
        const ptyFixture = createMockPtyFixture();
        const spawnSpy = vi.fn(async () => ptyFixture.pty);
        const mountSpy = vi.fn();
        const stopSpy = vi.fn(async () => ({}));
        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({ ok: true, wasm: true, bigint: true, jspi: true, problems: [] }),
            createKernel: async () => ({ mount: mountSpy, spawn: spawnSpy, stop: stopSpy }),
        }));
        const statuses: string[] = [];
        render(<GhostTerminal portalId={42} onStatusChange={s => statuses.push(s)} />);
        await waitFor(() => expect(spawnSpy).toHaveBeenCalledWith("/bin/bash", ["-l"], { cols: 80, rows: 24 }));
        await waitFor(() => expect(statuses).toContain("connected"));
        expect(mountSpy).not.toHaveBeenCalled();
        expect(stopSpy).not.toHaveBeenCalled();
        expect(terminalRecords[0].writes.join("")).toContain("FS hello timed out");
        expect(terminalRecords[0].writes.join("")).toContain("continuing without /host");
        expect(fsMock.clients[0].close).toHaveBeenCalled();
    });

    it("skips vm.mount and reports the probe error when the remote agent does not answer GETATTR /", async () => {
        fsMock.probeFactory = () =>
            Promise.reject(new Error("ETIMEDOUT: remote agent did not respond to host filesystem probe (agent may predate portal FS support)"));
        const ptyFixture = createMockPtyFixture();
        const spawnSpy = vi.fn(async () => ptyFixture.pty);
        const mountSpy = vi.fn();
        const stopSpy = vi.fn(async () => ({}));
        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({ ok: true, wasm: true, bigint: true, jspi: true, problems: [] }),
            createKernel: async () => ({ mount: mountSpy, spawn: spawnSpy, stop: stopSpy }),
        }));
        const statuses: string[] = [];
        render(<GhostTerminal portalId={42} onStatusChange={s => statuses.push(s)} />);
        await waitFor(() => expect(spawnSpy).toHaveBeenCalledWith("/bin/bash", ["-l"], { cols: 80, rows: 24 }));
        await waitFor(() => expect(statuses).toContain("connected"));
        expect(mountSpy).not.toHaveBeenCalled();
        expect(stopSpy).not.toHaveBeenCalled();
        expect(terminalRecords[0].writes.join("")).toContain("predate portal FS support");
        expect(terminalRecords[0].writes.join("")).toContain("continuing without /host");
        expect(fsMock.clients[0].close).toHaveBeenCalled();
    });

    it("appends hostFs.lastError when vm.mount fails with an opaque 9P I/O error", async () => {
        fsMock.lastError = new Error("EIO: FS socket closed");
        const ptyFixture = createMockPtyFixture();
        const spawnSpy = vi.fn(async () => ptyFixture.pty);
        const stopSpy = vi.fn(async () => ({}));
        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({ ok: true, wasm: true, bigint: true, jspi: true, problems: [] }),
            createKernel: async () => ({
                mount: async () => { throw new Error("mount /host: mount fs1: I/O error"); },
                spawn: spawnSpy,
                stop: stopSpy,
            }),
        }));
        render(<GhostTerminal portalId={42} />);
        await waitFor(() => expect(spawnSpy).toHaveBeenCalledWith("/bin/bash", ["-l"], { cols: 80, rows: 24 }));
        expect(terminalRecords[0].writes.join("")).toContain("mount /host: mount fs1: I/O error (EIO: FS socket closed)");
        expect(fsMock.clients[0].close).toHaveBeenCalled();
    });

    it("renders JSPI compatibility guidance and reports disconnected when checkSupport fails", async () => {
        const createKernelSpy = vi.fn();

        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({
                ok: false,
                wasm: true,
                bigint: true,
                jspi: false,
                problems: ["WebAssembly.Suspending is not available"],
            }),
            createKernel: createKernelSpy,
        }));

        const statuses: string[] = [];
        render(
            <GhostTerminal
                portalId={42}
                isActive={true}
                onStatusChange={(s) => statuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(statuses).toEqual(["connecting", "disconnected"]);
        });

        expect(createKernelSpy).not.toHaveBeenCalled();

        const output = terminalRecords[0].writes.join("");
        expect(output).toContain("WebAssembly JSPI");
        expect(output).toContain("WebAssembly.Suspending is not available");
        expect(output).toContain("Chrome/Edge 137+");
    });

    it("tears down PTY and VM when portalId transitions to 0 while keeping terminal readable", async () => {
        const ptyFixture = createMockPtyFixture();
        const stopSpy = vi.fn(async () => ({ code: 0, kind: "stopped", reason: "portal_closed" }));

        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({
                ok: true,
                wasm: true,
                bigint: true,
                jspi: true,
                problems: [],
            }),
            createKernel: async () => ({
                mount: async () => ({ unmount: async () => {} }),
                spawn: async () => ptyFixture.pty,
                stop: stopSpy,
            }),
        }));

        const statuses: string[] = [];
        const { container, rerender, unmount } = render(
            <GhostTerminal
                portalId={42}
                isActive={true}
                onStatusChange={(s) => statuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(statuses).toEqual(["connecting", "connected"]);
        });

        rerender(
            <GhostTerminal
                portalId={0}
                isActive={true}
                onStatusChange={(s) => statuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(statuses).toEqual(["connecting", "connected", "disconnected"]);
        });

        const term = terminalRecords[0];
        expect(term.disposed).toBe(false);
        expect(ptyFixture.killSpy).toHaveBeenCalledTimes(1);
        expect(ptyFixture.closeSpy).toHaveBeenCalledTimes(1);
        expect(stopSpy).toHaveBeenCalledTimes(1);
        expect(stopSpy).toHaveBeenCalledWith({ reason: "portal_closed" });
        expect(container.querySelector('[data-xterm-mounted="true"]')).toBeInTheDocument();
        expect(term.writes.join("")).toContain("Active portal closed");

        unmount();
        expect(stopSpy).toHaveBeenCalledTimes(1);
    });

    it("boots a new shell when portalId goes N -> 0 -> M, not just on the first positive transition", async () => {
        // Closing the portal (N -> 0) tears down the session but has
        // nothing new to start yet, so it must not consume the one-shot
        // scheduleStart. Reopening on a different portal (0 -> M) must still
        // boot a fresh shell rather than silently no-op because the torn
        // down session object is cancelled/already-started.
        const firstPty = createMockPtyFixture();
        const secondPty = createMockPtyFixture();
        const spawnSpy = vi.fn(async () => firstPty.pty);
        const stopSpy = vi.fn(async () => ({}));

        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({ ok: true, wasm: true, bigint: true, jspi: true, problems: [] }),
            createKernel: async () => ({
                mount: async () => ({ unmount: async () => {} }),
                spawn: spawnSpy,
                stop: stopSpy,
            }),
        }));

        const statuses: string[] = [];
        const { rerender } = render(
            <GhostTerminal portalId={42} isActive={true} onStatusChange={(s) => statuses.push(s)} />
        );
        await waitFor(() => expect(statuses).toEqual(["connecting", "connected"]));
        expect(spawnSpy).toHaveBeenCalledTimes(1);

        rerender(<GhostTerminal portalId={0} isActive={true} onStatusChange={(s) => statuses.push(s)} />);
        await waitFor(() => expect(statuses).toEqual(["connecting", "connected", "disconnected"]));

        spawnSpy.mockImplementation(async () => secondPty.pty);
        rerender(<GhostTerminal portalId={99} isActive={true} onStatusChange={(s) => statuses.push(s)} />);

        await waitFor(() => expect(spawnSpy).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(statuses).toEqual(["connecting", "connected", "disconnected", "connecting", "connected"]));
    });

    it("stops the VM without leaking when vm.spawn fails", async () => {
        const stopSpy = vi.fn(async () => ({ code: 0, kind: "stopped", reason: "boot_failed" }));
        const spawnSpy = vi.fn(async () => {
            throw new Error("kwtty handshake failed");
        });

        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({
                ok: true,
                wasm: true,
                bigint: true,
                jspi: true,
                problems: [],
            }),
            createKernel: async () => ({
                mount: async () => ({ unmount: async () => {} }),
                spawn: spawnSpy,
                stop: stopSpy,
            }),
        }));

        const statuses: string[] = [];
        const { unmount } = render(
            <GhostTerminal
                portalId={42}
                isActive={true}
                onStatusChange={(s) => statuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(statuses).toEqual(["connecting", "disconnected"]);
        });

        expect(stopSpy).toHaveBeenCalledTimes(1);
        expect(terminalRecords[0].writes.join("")).toContain("kwtty handshake failed");

        unmount();
        expect(stopSpy).toHaveBeenCalledTimes(1);
    });

    it("does not leak or orphan VMs under React StrictMode double-mount", async () => {
        const ptyFixture = createMockPtyFixture();
        const stopSpy = vi.fn(async () => ({ code: 0, kind: "stopped", reason: "unmounted" }));
        const createKernelSpy = vi.fn(
            async (): Promise<UnkernelInstance> => ({
                mount: async () => ({ unmount: async () => {} }),
                spawn: vi.fn(async () => ptyFixture.pty),
                stop: stopSpy,
            })
        );

        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({
                ok: true,
                wasm: true,
                bigint: true,
                jspi: true,
                problems: [],
            }),
            createKernel: createKernelSpy,
        }));

        const statuses: string[] = [];
        const { unmount } = render(
            <React.StrictMode>
                <GhostTerminal
                    portalId={42}
                    isActive={true}
                    onStatusChange={(s) => statuses.push(s)}
                />
            </React.StrictMode>
        );

        await waitFor(() => {
            expect(statuses).toEqual(["connecting", "connected"]);
        });

        expect(createKernelSpy).toHaveBeenCalledTimes(1);
        expect(stopSpy).not.toHaveBeenCalled();

        unmount();

        expect(stopSpy).toHaveBeenCalledTimes(1);
    });

    it("boots cleanly when portalId starts at 0 then becomes positive, and boots again after N -> 0 -> M", async () => {
        const ptyFixture = createMockPtyFixture();
        const secondPtyFixture = createMockPtyFixture();
        const stopSpy = vi.fn(async () => ({ code: 0, kind: "stopped", reason: "portal_closed" }));
        let bootCount = 0;
        const createKernelSpy = vi.fn(
            async (_opts: GhostCreateKernelConfig): Promise<UnkernelInstance> => {
                bootCount++;
                return {
                    mount: async () => ({ unmount: async () => {} }),
                    spawn: vi.fn(async () => (bootCount === 1 ? ptyFixture.pty : secondPtyFixture.pty)),
                    stop: stopSpy,
                };
            }
        );

        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({
                ok: true,
                wasm: true,
                bigint: true,
                jspi: true,
                problems: [],
            }),
            createKernel: createKernelSpy,
        }));

        const statuses: string[] = [];
        const { rerender, unmount } = render(
            <GhostTerminal
                portalId={0}
                isActive={true}
                onStatusChange={(s) => statuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(statuses).toEqual(["disconnected"]);
        });
        expect(createKernelSpy).not.toHaveBeenCalled();

        rerender(
            <GhostTerminal
                portalId={42}
                isActive={true}
                onStatusChange={(s) => statuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(statuses).toEqual(["disconnected", "connecting", "connected"]);
        });
        expect(createKernelSpy).toHaveBeenCalledTimes(1);
        expect(createKernelSpy.mock.calls[0][0].net.backend.servers).toContain("portal_id=42");

        rerender(
            <GhostTerminal
                portalId={0}
                isActive={true}
                onStatusChange={(s) => statuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(statuses).toEqual(["disconnected", "connecting", "connected", "disconnected"]);
        });
        expect(stopSpy).toHaveBeenCalledTimes(1);

        rerender(
            <GhostTerminal
                portalId={99}
                isActive={true}
                onStatusChange={(s) => statuses.push(s)}
            />
        );

        // The torn-down session from portal 42 is cancelled/already-started
        // and can never be restarted via scheduleStart; reopening on a
        // different portal must still get a fresh boot rather than silently
        // staying disconnected forever.
        await waitFor(() => expect(createKernelSpy).toHaveBeenCalledTimes(2));
        expect(createKernelSpy.mock.calls[1][0].net.backend.servers).toContain("portal_id=99");
        await waitFor(() => {
            expect(statuses).toEqual(["disconnected", "connecting", "connected", "disconnected", "connecting", "connected"]);
        });
        expect(terminalRecords[0].disposed).toBe(true);
        expect(terminalRecords[1]).toBeDefined();
        expect(terminalRecords[1].disposed).toBe(false);

        unmount();
    });

    it("replaces the mounted session when the active portal ID changes", async () => {
        const stopSpy = vi.fn(async () => ({}));
        const mountSpy = vi.fn(async () => ({ unmount: async () => {} }));
        const createKernelSpy = vi.fn(async (_opts: GhostCreateKernelConfig) => ({
            mount: mountSpy,
            spawn: vi.fn(async () => createMockPtyFixture().pty),
            stop: stopSpy,
        }));
        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({ ok: true, wasm: true, bigint: true, jspi: true, problems: [] }),
            createKernel: createKernelSpy,
        }));
        const { rerender, unmount } = render(<GhostTerminal portalId={42} />);
        await waitFor(() => expect(mountSpy).toHaveBeenCalledTimes(1));
        rerender(<GhostTerminal portalId={43} />);
        await waitFor(() => {
            expect(stopSpy).toHaveBeenCalledWith({ reason: "portal_changed" });
            expect(mountSpy).toHaveBeenCalledTimes(2);
        });
        expect(createKernelSpy.mock.calls[1][0].net.backend.servers).toContain("portal_id=43");
        expect(fsMock.clients).toHaveLength(2);
        expect(fsMock.clients[0].close).toHaveBeenCalled();
        unmount();
    });

    it("rejects empty or corrupt kernel responses with an error naming UNKERNEL_KERNEL_PATH", async () => {
        const createKernelSpy = vi.fn();

        setUnkernelModuleLoader(async () => ({
            checkSupport: async () => ({
                ok: true,
                wasm: true,
                bigint: true,
                jspi: true,
                problems: [],
            }),
            createKernel: createKernelSpy,
        }));

        fetchSpy.mockImplementationOnce(
            async () =>
                new Response(
                    new ReadableStream<Uint8Array>({
                        start(controller) {
                            controller.close();
                        },
                    }),
                    { status: 200 }
                )
        );

        const emptyStatuses: string[] = [];
        const firstRender = render(
            <GhostTerminal
                portalId={42}
                isActive={true}
                onStatusChange={(s) => emptyStatuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(emptyStatuses).toEqual(["connecting", "disconnected"]);
        });
        expect(createKernelSpy).not.toHaveBeenCalled();
        expect(terminalRecords[0].writes.join("")).toContain(UNKERNEL_KERNEL_PATH);
        firstRender.unmount();

        fetchSpy.mockImplementationOnce(
            async () =>
                new Response(
                    new ReadableStream<Uint8Array>({
                        start(controller) {
                            controller.enqueue(new TextEncoder().encode("<!doctype html>"));
                            controller.close();
                        },
                    }),
                    { status: 200, headers: { "Content-Type": "text/html" } }
                )
        );

        const corruptStatuses: string[] = [];
        const secondRender = render(
            <GhostTerminal
                portalId={42}
                isActive={true}
                onStatusChange={(s) => corruptStatuses.push(s)}
            />
        );

        await waitFor(() => {
            expect(corruptStatuses).toEqual(["connecting", "disconnected"]);
        });
        expect(createKernelSpy).not.toHaveBeenCalled();
        expect(terminalRecords[1].writes.join("")).toContain(UNKERNEL_KERNEL_PATH);
        secondRender.unmount();
    });
});
