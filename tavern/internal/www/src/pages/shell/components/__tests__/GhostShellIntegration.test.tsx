import React, { useState } from "react";
import { gzipSync } from "zlib";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MockedProvider } from "@apollo/client/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";

import Shell from "../../index";
import ShellPivotsDrawer from "../ShellPivotsDrawer";
import { GET_OPERATOR_NOTES } from "../../graphql";
import { AuthorizationContext } from "../../../../context/AuthorizationContext";
import { WebsocketControlFlowSignal, WebsocketMessage, WebsocketMessageKind } from "../../websocket";
import {
    GhostCreateKernelConfig,
    UnkernelInstance,
    UnkernelPty,
    UnkernelPtyEnd,
    setUnkernelModuleLoader,
} from "../../../../lib/unkernel-adapter";

interface MockTerminalRecord {
    cols: number;
    rows: number;
    writes: string[];
    disposed: boolean;
    emitData: (data: string) => void;
}

const terminalRecords: MockTerminalRecord[] = [];
const SAMPLE_WASM_BYTES = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const SAMPLE_WASM_GZ_BYTES = new Uint8Array(gzipSync(SAMPLE_WASM_BYTES));

interface MockAdapterController {
    onMessage: (msg: WebsocketMessage) => void;
    onReady?: () => void;
    onStatusChange?: (status: "connected" | "disconnected" | "reconnecting", msg?: string) => void;
    inputSpy: ReturnType<typeof vi.fn<[string], { status: string }>>;
    pasteInputSpy: ReturnType<typeof vi.fn<[string], { status: string }>>;
    resetSpy: ReturnType<typeof vi.fn<[], void>>;
}

let latestAdapter: MockAdapterController | null = null;

vi.mock("@xterm/xterm", () => {
    class MockTerminal {
        cols = 80;
        rows = 24;
        options: Record<string, unknown>;
        buffer = { active: { type: "normal", baseY: 0, cursorY: 0, viewportY: 0, getLine: () => undefined } };
        parser = { registerCsiHandler: vi.fn() };
        private dataListeners: Array<(data: string) => void> = [];
        private record: MockTerminalRecord;

        constructor(opts: Record<string, unknown> = {}) {
            this.options = { ...opts };
            const record: MockTerminalRecord = {
                cols: this.cols,
                rows: this.rows,
                writes: [],
                disposed: false,
                emitData: (data: string) => {
                    for (const listener of this.dataListeners) {
                        listener(data);
                    }
                },
            };
            this.record = record;
            terminalRecords.push(record);
        }

        loadAddon() {}

        open(el: HTMLElement) {
            el.setAttribute("data-xterm-mounted", "true");
        }

        attachCustomKeyEventHandler = vi.fn();

        write(data: string | Uint8Array) {
            const text = typeof data === "string" ? data : new TextDecoder().decode(data);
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

        onResize() {
            return { dispose: () => {} };
        }

        onWriteParsed() {
            return { dispose: () => {} };
        }

        onCursorMove() {
            return { dispose: () => {} };
        }

        onScroll() {
            return { dispose: () => {} };
        }

        onRender() {
            return { dispose: () => {} };
        }

        refresh = vi.fn();
        scrollToBottom = vi.fn();
        focus = vi.fn();

        dispose() {
            this.record.disposed = true;
        }
    }

    return { Terminal: MockTerminal };
});

vi.mock("../../../../lib/portal-fs", () => ({
    FS_NINEP_REQUEST_TIMEOUT_MS: 60_000,
    PortalFsClient: class {
        ready = Promise.resolve("42");
        close() {}
    },
    PortalHostFs: class {
    },
}));

vi.mock("xterm-addon-fit", () => {
    class MockFitAddon {
        fit = vi.fn();
    }
    return { FitAddon: MockFitAddon };
});

vi.mock("../../../../lib/browser-adapter", async () => {
    const actual = await vi.importActual<typeof import("../../../../lib/browser-adapter")>(
        "../../../../lib/browser-adapter"
    );

    class MockBrowserWasmAdapter {
        public version = "0.4.1";
        private ready = false;
        private inputSpy = vi.fn((_line: string) => ({ status: "complete" }));
        private pasteInputSpy = vi.fn((_text: string) => ({ status: "complete" }));
        private resetSpy = vi.fn(() => {});
        private onMessage: (msg: WebsocketMessage) => void;
        private onReady?: () => void;
        private onStatusChange?: (
            status: "connected" | "disconnected" | "reconnecting",
            msg?: string
        ) => void;

        constructor(
            _url: string,
            onMessage: (msg: WebsocketMessage) => void,
            onReady?: () => void,
            onStatusChange?: (
                status: "connected" | "disconnected" | "reconnecting",
                msg?: string
            ) => void
        ) {
            this.onMessage = onMessage;
            this.onReady = onReady;
            this.onStatusChange = onStatusChange;
            latestAdapter = {
                onMessage,
                onReady,
                onStatusChange,
                inputSpy: this.inputSpy,
                pasteInputSpy: this.pasteInputSpy,
                resetSpy: this.resetSpy,
            };
        }

        init() {
            this.ready = true;
            this.onStatusChange?.("connected");
            this.onReady?.();
        }

        isReady() {
            return this.ready;
        }

        input(line: string) {
            return this.inputSpy(line);
        }

        paste_input(text: string) {
            return this.pasteInputSpy(text);
        }

        complete() {
            return { suggestions: [], start: 0 };
        }

        reset() {
            this.resetSpy();
        }

        reconnect() {}

        close() {
            this.ready = false;
        }
    }

    return {
        ...actual,
        BrowserWasmAdapter: MockBrowserWasmAdapter,
    };
});

vi.mock("../../hooks/useShellData", () => ({
    useShellData: (shellId?: string) => {
        const [portalId, setPortalId] = useState<number | null>(null);
        return {
            loading: false,
            error: undefined,
            shellData: {
                node: {
                    id: shellId || "1",
                    closedAt: null,
                    owner: { id: "u1", name: "operator1" },
                    beacon: {
                        id: "b1",
                        name: "beacon-alpha",
                        principal: "root",
                        interval: 60,
                        transport: "TRANSPORT_HTTP1",
                        host: {
                            id: "h1",
                            name: "target-host",
                            primaryIP: "10.0.0.10",
                            platform: "PLATFORM_LINUX",
                            tags: { edges: [] },
                        },
                    },
                    pivots: { edges: [] },
                    portals: [],
                },
            },
            beaconData: {
                node: {
                    id: "b1",
                    interval: 60,
                    lastSeenAt: new Date().toISOString(),
                },
            },
            portalId,
            setPortalId,
            activeUsers: [],
            shellTasks: [],
            allShellTasks: [],
            queuedTasks: [],
            runningTasks: [],
            stuckTask: null,
            stuckElapsedSeconds: 0,
            pivots: [],
            tomes: [],
            refetchTomes: vi.fn(),
            allCredentials: [],
            networkHosts: [
                {
                    id: "h1",
                    hostId: "h1",
                    name: "target-host",
                    primaryIP: "10.0.0.10",
                    isCurrentHost: true,
                    hasOnlineBeacon: true,
                    beacons: [],
                    credentials: [],
                    openPorts: [],
                    networks: [],
                    tags: [],
                },
            ],
            hostShells: [],
            currentHostBeacons: [],
            refetchHistory: vi.fn(),
            refetchKnowledgeGraph: vi.fn(),
            refetchShell: vi.fn().mockResolvedValue(undefined),
        };
    },
}));

vi.mock("../../../../components/notifications/NotificationBell", () => ({
    default: () => <div data-testid="notification-bell" />,
}));

vi.mock("@chakra-ui/react", async () => {
    const actual = await vi.importActual<typeof import("@chakra-ui/react")>("@chakra-ui/react");
    return {
        ...actual,
        Tooltip: ({ children, label }: any) => (
            <div title={typeof label === "string" ? label : "tooltip"}>{children}</div>
        ),
    };
});

function createMockPty() {
    let resolveEnded!: (end: UnkernelPtyEnd) => void;
    const ended = new Promise<UnkernelPtyEnd>((resolve) => {
        resolveEnded = resolve;
    });
    const output = new ReadableStream<Uint8Array>({
        start() {},
    });
    const killSpy = vi.fn();
    const closeSpy = vi.fn(async () => {
        resolveEnded({ type: "closed" });
    });
    const pty: UnkernelPty = {
        cols: 80,
        rows: 24,
        output,
        write: vi.fn(async () => {}),
        resize: vi.fn(),
        kill: killSpy,
        close: closeSpy,
        ended,
    };
    return {
        pty,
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

function renderShellPage() {
    localStorage.setItem("tavern_shell_nux_dismissed_v1", "true");
    const apolloMocks = [
        {
            request: {
                query: GET_OPERATOR_NOTES,
                variables: {},
            },
            result: {
                data: {
                    operatorNotes: {
                        edges: [],
                    },
                },
            },
        },
    ];
    return render(
        <MockedProvider mocks={apolloMocks} addTypename={false}>
            <AuthorizationContext.Provider
                value={{
                    data: {
                        me: {
                            id: "u1",
                            name: "operator1",
                            photoURL: "",
                            isActivated: true,
                            isAdmin: true,
                        },
                    },
                    isLoading: false,
                    error: undefined,
                }}
            >
                <MemoryRouter initialEntries={["/shells/1"]}>
                    <Routes>
                        <Route path="/shells/:shellId" element={<Shell />} />
                    </Routes>
                </MemoryRouter>
            </AuthorizationContext.Provider>
        </MockedProvider>
    );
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

describe("Ghost Shell page integration", () => {
    beforeEach(() => {
        terminalRecords.length = 0;
        latestAdapter = null;
        localStorage.clear();
        sessionStorage.clear();
        setUnkernelModuleLoader(null);
        vi.spyOn(globalThis, "fetch").mockImplementation(async () => createGzipKernelResponse());
    });

    afterEach(() => {
        setUnkernelModuleLoader(null);
        vi.restoreAllMocks();
    });

    it("disables ShellHeader Ghost Shell button without a portal and opens independent Ghost tabs when portal is active", async () => {
        const stopSpies: Array<ReturnType<typeof vi.fn<[opts?: { reason?: string }], Promise<{ code: number; kind: "stopped"; reason: string }>>>> = [];
        const createKernelSpy = vi.fn(
            async (_opts: GhostCreateKernelConfig): Promise<UnkernelInstance> => {
                const { pty } = createMockPty();
                const stopSpy = vi.fn(async (_stopOpts?: { reason?: string }) => ({
                    code: 0,
                    kind: "stopped" as const,
                    reason: "unmounted",
                }));
                stopSpies.push(stopSpy);
                return {
                    mount: async () => ({ unmount: async () => {} }),
                    spawn: vi.fn(async () => pty),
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

        renderShellPage();

        await waitFor(() => {
            expect(latestAdapter).not.toBeNull();
        });

        const ghostButton = screen.getByTestId("shell-header-ghost-button");
        expect(ghostButton).toBeDisabled();
        fireEvent.click(ghostButton);
        expect(screen.queryByRole("tab", { name: /Ghost/i })).not.toBeInTheDocument();

        fireEvent.click(screen.getByLabelText("Toggle access"));
        const drawerGhostButton = screen.getByTestId("hosts-tree-open-ghost-button");
        expect(drawerGhostButton).toBeDisabled();
        fireEvent.click(drawerGhostButton);
        expect(screen.queryByRole("tab", { name: /Ghost/i })).not.toBeInTheDocument();

        act(() => {
            latestAdapter!.onMessage({
                kind: WebsocketMessageKind.ControlFlow,
                signal: WebsocketControlFlowSignal.PortalUpgrade,
                portal_id: 42,
            });
        });

        await waitFor(() => {
            expect(ghostButton).not.toBeDisabled();
            expect(drawerGhostButton).not.toBeDisabled();
        });

        fireEvent.click(ghostButton);

        await waitFor(() => {
            expect(createKernelSpy).toHaveBeenCalledTimes(1);
        });
        expect(createKernelSpy.mock.calls[0][0].net.backend.servers).toContain("portal_id=42");
        expect(screen.getAllByRole("tab", { name: /Ghost/i })).toHaveLength(1);

        fireEvent.click(drawerGhostButton);

        await waitFor(() => {
            expect(createKernelSpy).toHaveBeenCalledTimes(2);
        });
        expect(screen.getAllByRole("tab", { name: /Ghost/i })).toHaveLength(2);

        act(() => {
            latestAdapter!.onMessage({
                kind: WebsocketMessageKind.ControlFlow,
                signal: WebsocketControlFlowSignal.PortalDowngrade,
            });
        });

        await waitFor(() => {
            expect(ghostButton).toBeDisabled();
            expect(stopSpies[0]).toHaveBeenCalledWith({ reason: "portal_closed" });
            expect(stopSpies[1]).toHaveBeenCalledWith({ reason: "portal_closed" });
        });

        expect(screen.getAllByRole("tab", { name: /Ghost/i })).toHaveLength(2);
    });

    it("handles ghost() command in shell terminal with portal-required error, tab open, and clean unmount on close", async () => {
        const stopSpy = vi.fn(async () => ({
            code: 0,
            kind: "stopped" as const,
            reason: "unmounted",
        }));
        const createKernelSpy = vi.fn(
            async (_opts: GhostCreateKernelConfig): Promise<UnkernelInstance> => {
                const { pty } = createMockPty();
                return {
                    mount: async () => ({ unmount: async () => {} }),
                    spawn: vi.fn(async () => pty),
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

        renderShellPage();

        await waitFor(() => {
            expect(latestAdapter).not.toBeNull();
            expect(terminalRecords.some((r) => !r.disposed)).toBe(true);
        });

        const getActiveMainTerm = () => {
            const active = terminalRecords.filter((r) => !r.disposed);
            return active[active.length - 1];
        };

        const mainTerm = getActiveMainTerm();

        act(() => {
            for (const ch of "ghost()") {
                mainTerm.emitData(ch);
            }
            mainTerm.emitData("\r");
        });

        expect(mainTerm.writes.join("")).toContain(
            "Error: An active portal is required to initiate a Ghost Shell session."
        );
        expect(latestAdapter!.inputSpy).not.toHaveBeenCalled();
        expect(latestAdapter!.pasteInputSpy).not.toHaveBeenCalled();
        expect(screen.queryByRole("tab", { name: /Ghost/i })).not.toBeInTheDocument();

        act(() => {
            latestAdapter!.onMessage({
                kind: WebsocketMessageKind.ControlFlow,
                signal: WebsocketControlFlowSignal.PortalUpgrade,
                portal_id: 77,
            });
        });

        const termCountBeforeGhost = terminalRecords.length;

        act(() => {
            for (const ch of "ghost( )") {
                mainTerm.emitData(ch);
            }
            mainTerm.emitData("\r");
        });

        expect(mainTerm.writes.join("")).toContain("Opening Ghost Shell session...");
        expect(latestAdapter!.inputSpy).not.toHaveBeenCalled();
        expect(latestAdapter!.pasteInputSpy).not.toHaveBeenCalled();

        await waitFor(() => {
            expect(createKernelSpy).toHaveBeenCalledTimes(1);
        });
        expect(createKernelSpy.mock.calls[0][0].net.backend.servers).toContain("portal_id=77");
        expect(screen.getByRole("tab", { name: /Ghost/i })).toBeInTheDocument();

        const ghostTermRecord = terminalRecords[termCountBeforeGhost];
        expect(ghostTermRecord).toBeDefined();
        expect(ghostTermRecord.disposed).toBe(false);

        const closeBtn = screen.getByLabelText("Minimize Ghost tab");
        fireEvent.click(closeBtn);

        await waitFor(() => {
            expect(screen.queryByRole("tab", { name: /Ghost/i })).not.toBeInTheDocument();
        });
        expect(stopSpy).toHaveBeenCalledTimes(1);
        expect(ghostTermRecord.disposed).toBe(true);

        act(() => {
            for (const ch of "ghost(1)") {
                mainTerm.emitData(ch);
            }
            mainTerm.emitData("\r");
        });
        expect(latestAdapter!.inputSpy).toHaveBeenCalledWith("ghost(1)");

        act(() => {
            for (const ch of "ghost(); print(1)") {
                mainTerm.emitData(ch);
            }
            mainTerm.emitData("\r");
        });
        expect(latestAdapter!.inputSpy).toHaveBeenCalledWith("ghost(); print(1)");

        act(() => {
            for (const ch of "ghost(); # open ghost") {
                mainTerm.emitData(ch);
            }
            mainTerm.emitData("\r");
        });

        await waitFor(() => {
            expect(createKernelSpy).toHaveBeenCalledTimes(2);
        });
        expect(screen.getByRole("tab", { name: /Ghost/i })).toBeInTheDocument();
        expect(latestAdapter!.inputSpy).toHaveBeenCalledTimes(2);
    });

    it("renders Ghost Shell button in ShellPivotsDrawer alongside PTY and SSH when portal is active", () => {
        const onOpenPty = vi.fn();
        const onOpenSshModal = vi.fn();
        const onOpenGhost = vi.fn();

        render(
            <ShellPivotsDrawer
                isOpen={true}
                onClose={vi.fn()}
                portalId={42}
                pivots={[]}
                onOpenPivotTab={vi.fn()}
                onOpenPty={onOpenPty}
                onOpenSshModal={onOpenSshModal}
                onOpenGhost={onOpenGhost}
                onClosePortal={vi.fn()}
            />
        );

        const ptyBtn = screen.getByRole("button", { name: "PTY" });
        const sshBtn = screen.getByRole("button", { name: "SSH" });
        const ghostBtn = screen.getByRole("button", { name: "Ghost Shell" });

        expect(ptyBtn.compareDocumentPosition(sshBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(sshBtn.compareDocumentPosition(ghostBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        fireEvent.click(ghostBtn);
        expect(onOpenGhost).toHaveBeenCalledTimes(1);
    });
});
