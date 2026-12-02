import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "xterm-addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
    GhostBootProgress,
    UnkernelInstance,
    UnkernelMountHandle,
    UnkernelPty,
    UnkernelPtyEnd,
    checkGhostSupport,
    createGhostKernel,
} from "../../../lib/unkernel-adapter";
import { FS_NINEP_REQUEST_TIMEOUT_MS, PortalFsClient, PortalHostFs } from "../../../lib/portal-fs";
import { PortalStreamStatus } from "./useStreamingTerminal";
import {
    getViewportNonEmptyLineCount,
    handleTerminalCustomKeyEvent,
    isTerminalElementVisible,
    transformClearAnsiForScrollback,
} from "./shellUtils";

export interface UseGhostTerminalOptions {
    portalId: number;
    isActive?: boolean;
    layoutKey?: string;
    fontSize?: number;
    memoryMiB?: number;
    onStatusChange?: (status: PortalStreamStatus) => void;
    onConnectionStatusChange?: (status: PortalStreamStatus) => void;
}

interface GhostSession {
    vm: UnkernelInstance | null;
    pty: UnkernelPty | null;
    reader: ReadableStreamDefaultReader<Uint8Array> | null;
    fsClient: PortalFsClient | null;
    mount: UnkernelMountHandle | null;
    lastSentSize: { cols: number; rows: number };
    hasStarted: boolean;
    cancelled: boolean;
    scheduleStart: (targetPortalId: number) => void;
    teardown: (reason: string) => void;
}

function formatPtyEndDetail(end: UnkernelPtyEnd): string {
    switch (end.type) {
        case "exit":
            return `code ${end.code}`;
        case "signal":
            return `signal ${end.signal}`;
        case "closed":
            return "closed";
        case "lost":
            return "connection lost";
    }
}

function releaseReaderLock(reader: ReadableStreamDefaultReader<Uint8Array>): void {
    try {
        reader.releaseLock();
    } catch {
        return;
    }
}

function syncPtyDimensions(
    pty: UnkernelPty | null,
    lastSent: { cols: number; rows: number },
    cols: number,
    rows: number
): void {
    if (!pty || cols <= 0 || rows <= 0) {
        return;
    }
    if (lastSent.cols === cols && lastSent.rows === rows) {
        return;
    }
    lastSent.cols = cols;
    lastSent.rows = rows;
    try {
        pty.resize(cols, rows);
    } catch {
        return;
    }
}

export function useGhostTerminal({
    portalId,
    isActive,
    layoutKey,
    fontSize = 13,
    memoryMiB,
    onStatusChange,
    onConnectionStatusChange,
}: UseGhostTerminalOptions) {
    const termRef = useRef<HTMLDivElement>(null);
    const [sessionVersion, setSessionVersion] = useState(0);
    const termInstance = useRef<Terminal | null>(null);
    const fitAddonRef = useRef<FitAddon | null>(null);
    const fontSizeRef = useRef<number>(fontSize);
    const portalIdRef = useRef<number>(portalId);
    const prevPortalIdRef = useRef<number>(portalId);
    const memoryMiBRef = useRef<number | undefined>(memoryMiB);
    const isActiveRef = useRef<boolean | undefined>(isActive);
    const activeSessionRef = useRef<GhostSession | null>(null);
    const portalClosedNotifiedRef = useRef<boolean>(false);
    const onStatusChangeRef = useRef(onStatusChange);
    const onConnectionStatusChangeRef = useRef(onConnectionStatusChange);

    portalIdRef.current = portalId;
    memoryMiBRef.current = memoryMiB;
    isActiveRef.current = isActive;

    useEffect(() => {
        onStatusChangeRef.current = onStatusChange;
        onConnectionStatusChangeRef.current = onConnectionStatusChange;
    }, [onStatusChange, onConnectionStatusChange]);

    const reportStatus = (status: PortalStreamStatus) => {
        onStatusChangeRef.current?.(status);
        onConnectionStatusChangeRef.current?.(status);
    };
    const reportStatusRef = useRef(reportStatus);
    reportStatusRef.current = reportStatus;

    useEffect(() => {
        if (!termRef.current) return;

        const term = new Terminal({
            cursorBlink: true,
            theme: {
                background: "#11131a",
                foreground: "#e2e8f0",
                cursor: "#e2e8f0",
                cursorAccent: "#11131a",
                selectionBackground: "rgba(148, 163, 184, 0.28)",
            },
            fontFamily:
                "'JetBrains Mono', 'Fira Code', 'SFMono-Regular', Menlo, Monaco, Consolas, monospace",
            fontSize: fontSizeRef.current,
            lineHeight: 1.35,
            scrollback: 10_000_000,
        });

        term.parser?.registerCsiHandler({ final: "J" }, (params) => {
            return params[0] === 3;
        });

        const fitAddon = new FitAddon();
        fitAddonRef.current = fitAddon;
        portalClosedNotifiedRef.current = false;
        term.loadAddon(fitAddon);

        term.open(termRef.current);
        if (isTerminalElementVisible(termRef.current)) {
            fitAddon.fit();
        }
        termInstance.current = term;

        term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
            return handleTerminalCustomKeyEvent(ev, term);
        });

        const abortController = new AbortController();
        let startTimer: ReturnType<typeof setTimeout> | null = null;

        const stopVm = (vm: UnkernelInstance | null, reason: string) => {
            if (!vm) return;
            void Promise.resolve(vm.stop({ reason })).catch(() => {});
        };

        const teardownPty = (pty: UnkernelPty | null) => {
            if (!pty) return;
            try {
                pty.kill("SIGTERM");
            } catch {
                void 0;
            }
            void Promise.resolve(pty.close()).catch(() => {});
        };

        const session: GhostSession = {
            vm: null,
            pty: null,
            reader: null,
            fsClient: null,
            mount: null,
            lastSentSize: { cols: 0, rows: 0 },
            hasStarted: false,
            cancelled: false,
            scheduleStart: () => {},
            teardown: () => {},
        };

        const releaseResources = (reason: string) => {
            const fsClient = session.fsClient;
            session.fsClient = null;
            fsClient?.close();
            const mount = session.mount;
            session.mount = null;
            if (mount) void Promise.resolve(mount.unmount()).catch(() => {});
            const reader = session.reader;
            session.reader = null;
            if (reader) {
                void reader
                    .cancel()
                    .catch(() => {})
                    .finally(() => releaseReaderLock(reader));
            }

            const pty = session.pty;
            session.pty = null;
            teardownPty(pty);

            const vm = session.vm;
            session.vm = null;
            stopVm(vm, reason);
        };

        session.teardown = (reason: string) => {
            session.cancelled = true;
            if (startTimer !== null) {
                clearTimeout(startTimer);
                startTimer = null;
            }
            abortController.abort();
            releaseResources(reason);
        };

        activeSessionRef.current = session;

        const fitAndResize = () => {
            if (session.cancelled || !isTerminalElementVisible(termRef.current)) {
                return;
            }
            fitAddon.fit();
            syncPtyDimensions(session.pty, session.lastSentSize, term.cols, term.rows);
        };

        const handleWindowResize = () => {
            fitAndResize();
        };
        window.addEventListener("resize", handleWindowResize);

        const resizeObserver =
            typeof ResizeObserver !== "undefined"
                ? new ResizeObserver(() => {
                      fitAndResize();
                  })
                : null;
        resizeObserver?.observe(termRef.current);

        const dataDisposable = term.onData((data) => {
            if (session.cancelled || !session.pty) return;
            void session.pty.write(data).catch(() => {});
        });

        const resizeDisposable = term.onResize(({ cols, rows }) => {
            if (session.cancelled) return;
            syncPtyDimensions(session.pty, session.lastSentSize, cols, rows);
        });

        const startGhostShell = async (initialPortalId: number) => {
            if (!initialPortalId || initialPortalId <= 0) {
                term.options.cursorBlink = false;
                term.write("\x1b[90m[*] Waiting for active portal...\x1b[0m\r\n");
                reportStatusRef.current("disconnected");
                return;
            }

            reportStatusRef.current("connecting");
            term.write("\x1b[90m[*] Loading Ghost Shell runtime...\x1b[0m\r\n");

            try {
                const support = await checkGhostSupport();
                if (session.cancelled) return;

                if (!support.ok) {
                    term.options.cursorBlink = false;
                    term.write(
                        "\r\n\x1b[31m[-] Ghost Shell requires WebAssembly JSPI support.\x1b[0m\r\n"
                    );
                    for (const problem of support.problems) {
                        term.write(`\x1b[31m    - ${problem}\x1b[0m\r\n`);
                    }
                    term.write(
                        "\x1b[90m[*] Supported browsers: Chrome/Edge 137+, Firefox 153+, or Safari 27+ with WebAssembly JSPI enabled.\x1b[0m\r\n"
                    );
                    reportStatusRef.current("disconnected");
                    return;
                }

                term.write("\x1b[90m[*] Booting Linux kernel...\x1b[0m\r\n");
                let announcedRootfs = false;

                const onProgress = (progress: GhostBootProgress) => {
                    if (session.cancelled) return;
                    if (progress.stage === "start" && !announcedRootfs) {
                        announcedRootfs = true;
                        term.write("\x1b[90m[*] Mounting Kali Linux rootfs...\x1b[0m\r\n");
                    }
                };

                const vm = await createGhostKernel({
                    portalId: initialPortalId,
                    memoryMiB: memoryMiBRef.current,
                    onProgress,
                    signal: abortController.signal,
                });

                if (session.cancelled) {
                    stopVm(vm, "unmounted");
                    return;
                }

                session.vm = vm;
                if (vm.exited) {
                    void vm.exited.then(() => {
                        if (!session.cancelled && session.vm === vm) {
                            session.teardown("guest_exited");
                            term.options.cursorBlink = false;
                            reportStatusRef.current("disconnected");
                        }
                    }).catch(() => {
                        if (!session.cancelled && session.vm === vm) session.teardown("guest_exited");
                    });
                }

                // The /host mount is a convenience, not a shell dependency: a
                // non-Unix imix agent answers every FS request with ENOTSUP,
                // and an older agent built before the FS protocol existed
                // never answers at all. Probe "/" before calling vm.mount so
                // unsupported/older agents report the real reason (instead of
                // 9P collapsing it into an opaque "I/O error") and do not
                // leave an empty /host directory behind in the guest.
                let actualPortalId: number | string = initialPortalId;
                term.write("\x1b[90m[*] Mounting live host filesystem at /host...\x1b[0m\r\n");
                let hostFs: PortalHostFs | null = null;
                try {
                    const fsClient = new PortalFsClient(initialPortalId, { signal: abortController.signal });
                    session.fsClient = fsClient;
                    actualPortalId = await fsClient.ready;
                    if (session.cancelled) return;
                    hostFs = new PortalHostFs(fsClient);
                    if (typeof hostFs.probe === "function") {
                        await hostFs.probe();
                    }
                    if (session.cancelled) return;
                    const mount = await vm.mount("/host", hostFs, { readOnly: true, requestTimeout: FS_NINEP_REQUEST_TIMEOUT_MS });
                    if (session.cancelled) {
                        void Promise.resolve(mount.unmount()).catch(() => {});
                        return;
                    }
                    session.mount = mount;
                    term.write(`\x1b[90m[*] /host mounted via Portal #${actualPortalId}\x1b[0m\r\n`);
                } catch (err) {
                    if (session.cancelled) return;
                    const fsClient = session.fsClient;
                    session.fsClient = null;
                    fsClient?.close();
                    const baseMessage = err instanceof Error ? err.message : String(err);
                    const causeMessage = hostFs?.lastError?.message;
                    const message =
                        causeMessage && !baseMessage.includes(causeMessage)
                            ? `${baseMessage} (${causeMessage})`
                            : baseMessage;
                    term.write(`\x1b[33m[*] Host filesystem bridge unavailable, continuing without /host: ${message}\x1b[0m\r\n`);
                }

                if (!announcedRootfs) {
                    announcedRootfs = true;
                    term.write("\x1b[90m[*] Mounting Kali Linux rootfs...\x1b[0m\r\n");
                }
                term.write("\x1b[90m[*] Starting shell...\x1b[0m\r\n");

                if (isTerminalElementVisible(termRef.current)) {
                    fitAddon.fit();
                }

                const cols = term.cols > 0 ? term.cols : 80;
                const rows = term.rows > 0 ? term.rows : 24;
                const pty = await vm.spawn("/bin/bash", ["-l"], { cols, rows });

                if (session.cancelled) {
                    teardownPty(pty);
                    session.vm = null;
                    stopVm(vm, "unmounted");
                    return;
                }

                session.pty = pty;
                session.lastSentSize = { cols, rows };

                term.write(`\x1b[90m[*] Ghost Shell ready (Portal #${actualPortalId})\x1b[0m\r\n\r\n`);

                if (!portalIdRef.current || portalIdRef.current <= 0) {
                    session.teardown("portal_closed");
                    term.options.cursorBlink = false;
                    reportStatusRef.current("disconnected");
                    return;
                }

                reportStatusRef.current("connected");
                term.options.cursorBlink = true;
                if (isActiveRef.current !== false) {
                    term.focus();
                }

                const reader = pty.output.getReader();
                session.reader = reader;
                const decoder = new TextDecoder();

                void (async () => {
                    try {
                        while (!session.cancelled) {
                            const { value, done } = await reader.read();
                            if (done || session.cancelled) break;
                            if (value && value.byteLength > 0) {
                                const chunk = decoder.decode(value, { stream: true });
                                if (chunk) {
                                    term.write(
                                        transformClearAnsiForScrollback(
                                            chunk,
                                            term.rows,
                                            getViewportNonEmptyLineCount(term),
                                            term.buffer?.active?.type === "alternate"
                                        )
                                    );
                                }
                            }
                        }
                        const remainder = decoder.decode();
                        if (!session.cancelled && remainder) {
                            term.write(remainder);
                        }
                    } catch {
                        return;
                    } finally {
                        releaseReaderLock(reader);
                        if (session.reader === reader) {
                            session.reader = null;
                        }
                    }
                })();

                void pty.ended
                    .then((end) => {
                        if (session.cancelled) return;
                        if (session.pty === pty) {
                            session.pty = null;
                        }
                        term.options.cursorBlink = false;
                        term.write(
                            `\r\n\x1b[33m[*] Ghost Shell exited (${formatPtyEndDetail(end)})\x1b[0m\r\n`
                        );
                        reportStatusRef.current("disconnected");
                        releaseResources("guest_exited");
                    })
                    .catch((err) => {
                        if (session.cancelled) return;
                        if (session.pty === pty) {
                            session.pty = null;
                        }
                        term.options.cursorBlink = false;
                        const message = err instanceof Error ? err.message : String(err);
                        term.write(`\r\n\x1b[31m[-] Ghost Shell error: ${message}\x1b[0m\r\n`);
                        reportStatusRef.current("disconnected");
                        releaseResources("guest_exited");
                    });
            } catch (err) {
                const wasCancelled = session.cancelled;
                releaseResources("boot_failed");
                if (wasCancelled) return;
                term.options.cursorBlink = false;
                const message = err instanceof Error ? err.message : String(err);
                term.write(`\r\n\x1b[31m[-] Failed to start Ghost Shell: ${message}\x1b[0m\r\n`);
                reportStatusRef.current("disconnected");
            }
        };

        session.scheduleStart = (targetPortalId: number) => {
            if (session.cancelled || session.hasStarted || targetPortalId <= 0) {
                return;
            }
            if (startTimer !== null) {
                clearTimeout(startTimer);
                startTimer = null;
            }
            startTimer = setTimeout(() => {
                startTimer = null;
                if (session.cancelled || session.hasStarted) return;
                session.hasStarted = true;
                void startGhostShell(targetPortalId);
            }, 0);
        };

        if (portalIdRef.current > 0) {
            session.scheduleStart(portalIdRef.current);
        } else {
            startTimer = setTimeout(() => {
                startTimer = null;
                if (session.cancelled || session.hasStarted) return;
                if (portalIdRef.current > 0) {
                    session.hasStarted = true;
                    void startGhostShell(portalIdRef.current);
                    return;
                }
                term.options.cursorBlink = false;
                term.write("\x1b[90m[*] Waiting for active portal...\x1b[0m\r\n");
                reportStatusRef.current("disconnected");
            }, 0);
        }

        return () => {
            session.teardown("unmounted");
            if (activeSessionRef.current === session) {
                activeSessionRef.current = null;
            }
            window.removeEventListener("resize", handleWindowResize);
            resizeObserver?.disconnect();
            dataDisposable.dispose();
            resizeDisposable.dispose();
            if (fitAddonRef.current === fitAddon) {
                fitAddonRef.current = null;
            }
            if (termInstance.current === term) {
                termInstance.current = null;
            }
            term.dispose();
        };
    }, [sessionVersion]);

    useEffect(() => {
        const prevPortalId = prevPortalIdRef.current;
        prevPortalIdRef.current = portalId;
        if (prevPortalId <= 0 && portalId > 0) {
            const session = activeSessionRef.current;
            // A session that already started and was torn down (the N -> 0
            // -> M case: the portal closed, which cancels the session below
            // without bumping sessionVersion since there was nothing to
            // restart yet, and then a new portal opens) can never be
            // restarted via scheduleStart — it permanently no-ops once
            // cancelled or started. Only the genuine "still waiting for the
            // first positive portalId" case (never started, never
            // cancelled) can reuse it; anything else needs a fresh session,
            // the same way a direct N -> M change gets one below.
            if (session && !session.cancelled && !session.hasStarted) {
                session.scheduleStart(portalId);
            } else {
                setSessionVersion(version => version + 1);
            }
            return;
        }
        if (prevPortalId > 0 && portalId !== prevPortalId) {
            activeSessionRef.current?.teardown(portalId > 0 ? "portal_changed" : "portal_closed");
            const term = termInstance.current;
            if (term) {
                term.options.cursorBlink = false;
                if (!portalClosedNotifiedRef.current) {
                    portalClosedNotifiedRef.current = true;
                    term.write(`\r\n\x1b[33m[*] ${portalId > 0 ? "Active portal changed" : "Active portal closed"} — network disconnected\x1b[0m\r\n`);
                }
            }
            reportStatusRef.current("disconnected");
        }
        if (prevPortalId > 0 && portalId > 0 && portalId !== prevPortalId) {
            setSessionVersion(version => version + 1);
        }
    }, [portalId]);

    useEffect(() => {
        fontSizeRef.current = fontSize;
        const term = termInstance.current;
        const fitAddon = fitAddonRef.current;
        if (!term) return;
        term.options.fontSize = fontSize;
        if (!fitAddon || !isTerminalElementVisible(termRef.current)) {
            return;
        }
        fitAddon.fit();
        if (term.rows > 0) {
            term.refresh?.(0, term.rows - 1);
        }
        const session = activeSessionRef.current;
        if (session) {
            syncPtyDimensions(session.pty, session.lastSentSize, term.cols, term.rows);
        }
    }, [fontSize]);

    const prevIsActiveRef = useRef<boolean | undefined>(isActive);

    useEffect(() => {
        const becameActive = Boolean(isActive && !prevIsActiveRef.current);
        prevIsActiveRef.current = isActive;

        if (!isActive) {
            return;
        }

        const syncLayoutAndRefresh = () => {
            const term = termInstance.current;
            const fitAddon = fitAddonRef.current;
            if (!term || !fitAddon || !isTerminalElementVisible(termRef.current)) {
                return;
            }
            fitAddon.fit();
            if (term.rows > 0) {
                term.refresh?.(0, term.rows - 1);
            }
            const session = activeSessionRef.current;
            if (session) {
                syncPtyDimensions(session.pty, session.lastSentSize, term.cols, term.rows);
            }
            if (becameActive) {
                term.focus();
            }
        };

        syncLayoutAndRefresh();
        const timer = setTimeout(syncLayoutAndRefresh, 0);
        const rafId =
            typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
                ? window.requestAnimationFrame(syncLayoutAndRefresh)
                : null;
        return () => {
            clearTimeout(timer);
            if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
                window.cancelAnimationFrame(rafId);
            }
        };
    }, [isActive, layoutKey]);

    return { termRef };
}
