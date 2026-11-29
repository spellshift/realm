import { render, screen, fireEvent } from "@testing-library/react";
import ShellHeader from "../ShellHeader";
import React from "react";
import { expect, describe, it, vi, beforeAll } from "vitest";
import { BrowserRouter } from "react-router-dom";
import "@testing-library/jest-dom";

// Polyfill ResizeObserver for Headless UI Menu in jsdom
beforeAll(() => {
    if (typeof globalThis.ResizeObserver === "undefined") {
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as unknown as typeof ResizeObserver;
    }
});

// Mock Tooltip because it often causes issues in tests
vi.mock("@chakra-ui/react", async () => {
    const actual = await vi.importActual("@chakra-ui/react");
    return {
        ...actual,
        Tooltip: ({ children, label }: any) => <div title={typeof label === 'string' ? label : "tooltip"}>{children}</div>,
    };
});

// Mock NotificationBell to avoid requiring ApolloProvider in ShellHeader tests
vi.mock("../../../../components/notifications/NotificationBell", () => ({
    default: () => <div data-testid="notification-bell" />,
}));

describe("ShellHeader", () => {
    const mockShellData = {
        node: {
            beacon: {
                name: "test-beacon",
                principal: "root",
                agentIdentifier: "agent-1",
                interval: 60,
                transport: "HTTP",
                host: {
                    id: "host-1",
                    name: "test-host",
                    primaryIP: "192.168.1.1",
                    externalIP: "8.8.8.8",
                    platform: "linux",
                    tags: { edges: [] }
                }
            }
        }
    };

    const defaultProps = {
        shellData: mockShellData,
        portalId: null as number | null,
        onExport: vi.fn(),
        onNewPortal: vi.fn(),
        onSshConnect: vi.fn(),
        onPtyOpen: vi.fn(),
        onSendCtrlC: vi.fn(),
        onSendCtrlR: vi.fn(),
        onClosePortal: vi.fn(),
    };

    it("omits shell-specific sidebar toggle, legacy Home link, breadcrumbs, and Pivots toggle", () => {
        render(
            <BrowserRouter>
                <ShellHeader {...defaultProps} onToggleHosts={vi.fn()} onToggleHistory={vi.fn()} />
            </BrowserRouter>
        );
        expect(screen.queryByTestId("status-bar-sidebar-toggle")).not.toBeInTheDocument();
        expect(screen.queryByTitle("Return Home")).not.toBeInTheDocument();
        expect(screen.queryByTestId("shell-breadcrumb-user-icon")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Toggle pivots")).not.toBeInTheDocument();
    });

    it("renders HostClusterBar inside header when clusterBarProps are provided", () => {
        const onFocusTab = vi.fn();
        const onCloseTab = vi.fn();
        render(
            <BrowserRouter>
                <ShellHeader
                    {...defaultProps}
                    clusterBarProps={{
                        clusters: [
                            {
                                hostId: "h1",
                                hostName: "web-01",
                                platform: "PLATFORM_LINUX",
                                privileged: true,
                                isActiveCluster: true,
                                displayedTab: {
                                    id: "shell-1",
                                    kind: "shell",
                                    hostId: "h1",
                                    hostName: "web-01",
                                    beaconName: "beacon-alpha",
                                    shellId: "1",
                                },
                                tabs: [
                                    {
                                        id: "shell-1",
                                        kind: "shell",
                                        hostId: "h1",
                                        hostName: "web-01",
                                        beaconName: "beacon-alpha",
                                        shellId: "1",
                                    },
                                ],
                            },
                        ],
                        activeTabId: "shell-1",
                        revealTabIdRef: { current: null },
                        launcherOptions: [],
                        openShellIds: new Set(["1"]),
                        onFocusTab,
                        onCloseTab,
                        onReorderHosts: vi.fn(),
                        onSelectLauncherBeacon: vi.fn(),
                    }}
                />
            </BrowserRouter>
        );

        expect(screen.getByText("web-01")).toBeInTheDocument();
        expect(screen.getByText("beacon-alpha")).toBeInTheDocument();
        fireEvent.click(screen.getByTestId("cluster-tab-shell-1"));
        expect(onFocusTab).toHaveBeenCalledTimes(1);
    });

    it("calls onExport when export menu item is clicked and omits redundant toolbar entries from actions menu", () => {
        const onExport = vi.fn();
        render(
            <BrowserRouter>
                <ShellHeader
                    {...defaultProps}
                    onExport={onExport}
                    onToggleComposer={vi.fn()}
                    onToggleHosts={vi.fn()}
                    onToggleNux={vi.fn()}
                />
            </BrowserRouter>
        );
        // Open the actions menu first
        const actionsButton = screen.getByLabelText("Shell actions");
        fireEvent.click(actionsButton);

        // Redundant toolbar items should not appear in the ... menu
        expect(screen.queryByText("Knowledge Graph")).not.toBeInTheDocument();
        expect(screen.queryByText("History")).not.toBeInTheDocument();
        expect(screen.queryByText("Composer")).not.toBeInTheDocument();
        expect(screen.queryByText("Operator Guide & Docs")).not.toBeInTheDocument();

        const exportButton = screen.getByText("Export");
        fireEvent.click(exportButton);
        expect(onExport).toHaveBeenCalled();
    });

    it("renders New Interpreter, Replay Tutorial, Documentation link, and Report a Bug in the actions menu while omitting portal/pty/ssh options", () => {
        const onSpawnFreshShell = vi.fn();
        const onReplayTutorial = vi.fn();
        const onNewPortal = vi.fn();
        render(
            <BrowserRouter>
                <ShellHeader
                    {...defaultProps}
                    onSpawnFreshShell={onSpawnFreshShell}
                    onReplayTutorial={onReplayTutorial}
                    onNewPortal={onNewPortal}
                    actionsMenuTourOpen={true}
                />
            </BrowserRouter>
        );

        const newInterpreterBtn = screen.getByText("New Interpreter").closest("button")!;
        const replayTutorialBtn = screen.getByText("Replay Tutorial").closest("button")!;
        const docsLink = screen.getByLabelText("Documentation");
        const reportBugLink = screen.getByLabelText("Report a bug");
        expect(newInterpreterBtn).toHaveClass("text-white");
        expect(replayTutorialBtn).toHaveClass("text-white");
        fireEvent.click(replayTutorialBtn);
        expect(onReplayTutorial).toHaveBeenCalledTimes(1);
        expect(docsLink).toHaveAttribute(
            "href",
            "https://docs.realm.pub/user-guide/eldritch"
        );
        expect(screen.getByText("Documentation")).toBeInTheDocument();
        expect(reportBugLink).toHaveAttribute(
            "href",
            "https://github.com/spellshift/realm/issues/new?template=bug_report.md"
        );
        expect(screen.getByText("Report a Bug")).toBeInTheDocument();

        // Redundant portal, pty, and ssh options should not appear in the ... menu
        expect(screen.queryByText("New Portal")).not.toBeInTheDocument();
        expect(screen.queryByText("Close Portal")).not.toBeInTheDocument();
        expect(screen.queryByText("SSH")).not.toBeInTheDocument();
        expect(screen.queryByText("PTY")).not.toBeInTheDocument();
    });

    it("renders unified toolbar background, active button highlight, and badges only for active queue", () => {
        const onToggleComposer = vi.fn();
        const onToggleHistory = vi.fn();

        const { rerender } = render(
            <BrowserRouter>
                <ShellHeader
                    {...defaultProps}
                    activeUsers={[{ id: "u1", name: "operator1" }]}
                    composerOpen={true}
                    onToggleComposer={onToggleComposer}
                    onToggleHistory={onToggleHistory}
                    historyCount={12}
                    activeQueueCount={0}
                />
            </BrowserRouter>
        );

        const toolbar = screen.getByTestId("shell-header-toolbar");
        expect(toolbar).toBeInTheDocument();
        expect(screen.getByTestId("shell-header-users-divider")).toBeInTheDocument();
        expect(screen.queryByTestId("status-bar-sidebar-toggle")).not.toBeInTheDocument();

        expect(screen.queryByLabelText("Toggle knowledge graph")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Toggle pivots")).not.toBeInTheDocument();

        const historyBtn = screen.getByLabelText("Toggle command history");
        fireEvent.click(historyBtn);
        expect(onToggleHistory).toHaveBeenCalled();
        // Completed history count (12) should NOT display when activeQueueCount is 0
        expect(screen.queryByText("12")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Toggle operator guide")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Toggle multi-line composer")).not.toBeInTheDocument();

        // When activeQueueCount > 0, History button displays the active queue badge
        const onToggleHosts = vi.fn();
        rerender(
            <BrowserRouter>
                <ShellHeader
                    {...defaultProps}
                    onToggleHistory={onToggleHistory}
                    onToggleHosts={onToggleHosts}
                    hostsOpen={true}
                    historyCount={12}
                    activeQueueCount={4}
                />
            </BrowserRouter>
        );
        expect(screen.getByText("4")).toBeInTheDocument();

        const accessBtn = screen.getByLabelText("Toggle access");
        expect(accessBtn).toHaveClass("bg-purple-600", "text-white");
        fireEvent.click(accessBtn);
        expect(onToggleHosts).toHaveBeenCalledTimes(1);
    });
});
