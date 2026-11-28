import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "xterm-addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
    GhostBootProgress,
    UnkernelInstance,
    UnkernelPty,
    UnkernelPtyEnd,
    checkGhostSupport,
    createGhostKernel,
} from "../../../lib/unkernel-adapter";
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
    isActive = true,
    layoutKey,
    fontSize = 13,
    memoryMiB,
    onStatusChange,
    onConnectionStatusChange,
}: UseGhostTerminalOptions) {
    const termRef = useRef<HTMLDivElement>(null);
    const termInstance = useRef<Terminal | null>(null);
    const fitAddonRef = useRef<FitAddon | null>(null);
    const fontSizeRef = useRef<number>(fontSize);
    const portalIdRef = useRef<number>(portalId);
    const prevPortalIdRef = useRef<number>(portalId);
    const memoryMiBRef = useRef<number | undefined>(memoryMiB);
    const isActiveRef = useRef<boolean>(isActive);
    const vmRef = useRef<UnkernelInstance | null>(null);
    const ptyRef = useRef<UnkernelPty | null>(null);
    const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
    const lastSentSizeRef = useRef<{ cols: number; rows: number }>({ cols: 0, rows: 0 });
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
        lastSentSizeRef.current = { cols: 0, rows: 0 };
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

        let cancelled = false;
        const abortController = new AbortController();

        const fitAndResize = () => {
            if (cancelled || !isTerminalElementVisible(termRef.current)) {
                return;
            }
            fitAddon.fit();
            syncPtyDimensions(ptyRef.current, lastSentSizeRef.current, term.cols, term.rows);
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
            if (cancelled || !ptyRef.current) return;
            void ptyRef.current.write(data).catch(() => {});
        });

        const resizeDisposable = term.onResize(({ cols, rows }) => {
            if (cancelled) return;
            syncPtyDimensions(ptyRef.current, lastSentSizeRef.current, cols, rows);
        });

        const stopVm = (vm: UnkernelInstance | null) => {
            if (!vm) return;
            void Promise.resolve(vm.stop({ reason: "unmounted" })).catch(() => {});
        };

        const teardownPty = (pty: UnkernelPty | null) => {
            if (!pty) return;
            try {
                pty.kill("SIGTERM");
            } catch {
            }
            void Promise.resolve(pty.close()).catch(() => {});
        };

        const startGhostShell = async () => {
            const initialPortalId = portalIdRef.current;
            if (!initialPortalId || initialPortalId <= 0) {
                term.options.cursorBlink = false;
                term.write("\x1b[31m[-] No active portal available for Ghost Shell\x1b[0m\r\n");
                reportStatusRef.current("disconnected");
                return;
            }

            reportStatusRef.current("connecting");
            term.write("\x1b[90m[*] Loading Ghost Shell runtime...\x1b[0m\r\n");

            try {
                const support = await checkGhostSupport();
                if (cancelled) return;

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
                    if (cancelled) return;
                    if (progress.stage === "start" && !announcedRootfs) {
                        announcedRootfs = true;
                        term.write("\x1b[90m[*] Mounting Alpine rootfs...\x1b[0m\r\n");
                    }
                };

                const vm = await createGhostKernel({
                    portalId: initialPortalId,
                    memoryMiB: memoryMiBRef.current,
                    onProgress,
                    signal: abortController.signal,
                });

                if (cancelled) {
                    stopVm(vm);
                    return;
                }

                vmRef.current = vm;

                if (!announcedRootfs) {
                    announcedRootfs = true;
                    term.write("\x1b[90m[*] Mounting Alpine rootfs...\x1b[0m\r\n");
                }
                term.write("\x1b[90m[*] Starting shell...\x1b[0m\r\n");

                if (isTerminalElementVisible(termRef.current)) {
                    fitAddon.fit();
                }

                const cols = term.cols > 0 ? term.cols : 80;
                const rows = term.rows > 0 ? term.rows : 24;
                const pty = await vm.spawn("/bin/sh", ["-l"], { cols, rows });

                if (cancelled) {
                    teardownPty(pty);
                    vmRef.current = null;
                    stopVm(vm);
                    return;
                }

                ptyRef.current = pty;
                lastSentSizeRef.current = { cols, rows };

                term.write(`\x1b[90m[*] Ghost Shell ready (Portal #${initialPortalId})\x1b[0m\r\n\r\n`);

                if (!portalIdRef.current || portalIdRef.current <= 0) {
                    reportStatusRef.current("disconnected");
                } else {
                    reportStatusRef.current("connected");
                    term.options.cursorBlink = true;
                    if (isActiveRef.current) {
                        term.focus();
                    }
                }

                const reader = pty.output.getReader();
                readerRef.current = reader;
                const decoder = new TextDecoder();

                void (async () => {
                    try {
                        while (!cancelled) {
                            const { value, done } = await reader.read();
                            if (done || cancelled) break;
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
                        if (!cancelled && remainder) {
                            term.write(remainder);
                        }
                    } catch {
                    }
                })();

                void pty.ended
                    .then((end) => {
                        if (cancelled) return;
                        ptyRef.current = null;
                        term.options.cursorBlink = false;
                        term.write(
                            `\r\n\x1b[33m[*] Ghost Shell exited (${formatPtyEndDetail(end)})\x1b[0m\r\n`
                        );
                        reportStatusRef.current("disconnected");
                    })
                    .catch((err) => {
                        if (cancelled) return;
                        ptyRef.current = null;
                        term.options.cursorBlink = false;
                        const message = err instanceof Error ? err.message : String(err);
                        term.write(`\r\n\x1b[31m[-] Ghost Shell error: ${message}\x1b[0m\r\n`);
                        reportStatusRef.current("disconnected");
                    });
            } catch (err) {
                if (cancelled) return;
                term.options.cursorBlink = false;
                const message = err instanceof Error ? err.message : String(err);
                term.write(`\r\n\x1b[31m[-] Failed to start Ghost Shell: ${message}\x1b[0m\r\n`);
                reportStatusRef.current("disconnected");
            }
        };

        const startTimer = setTimeout(() => {
            void startGhostShell();
        }, 0);

        return () => {
            cancelled = true;
            clearTimeout(startTimer);
            abortController.abort();
            window.removeEventListener("resize", handleWindowResize);
            resizeObserver?.disconnect();
            dataDisposable.dispose();
            resizeDisposable.dispose();

            const reader = readerRef.current;
            readerRef.current = null;
            if (reader) {
                void reader.cancel().catch(() => {});
            }

            const pty = ptyRef.current;
            ptyRef.current = null;
            teardownPty(pty);

            const vm = vmRef.current;
            vmRef.current = null;
            stopVm(vm);

            fitAddonRef.current = null;
            termInstance.current = null;
            term.dispose();
        };
    }, []);

    useEffect(() => {
        const prevPortalId = prevPortalIdRef.current;
        prevPortalIdRef.current = portalId;
        if (prevPortalId > 0 && (!portalId || portalId <= 0)) {
            const term = termInstance.current;
            if (term && !portalClosedNotifiedRef.current) {
                portalClosedNotifiedRef.current = true;
                term.write("\r\n\x1b[33m[*] Active portal closed — network disconnected\x1b[0m\r\n");
            }
            reportStatusRef.current("disconnected");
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
        syncPtyDimensions(ptyRef.current, lastSentSizeRef.current, term.cols, term.rows);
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
            syncPtyDimensions(ptyRef.current, lastSentSizeRef.current, term.cols, term.rows);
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
