import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import HostClusterBar from "../HostClusterBar";
import { HostClusterGroup } from "../../utils/workspaceClusterUtils";

const sampleClusters: HostClusterGroup[] = [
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
      beaconName: "beacon-root",
      principal: "root",
      shellId: "1",
    },
    tabs: [
      {
        id: "shell-1",
        kind: "shell",
        hostId: "h1",
        hostName: "web-01",
        beaconName: "beacon-root",
        principal: "root",
        shellId: "1",
      },
      {
        id: "pivot-10",
        kind: "pivot",
        hostId: "h1",
        hostName: "web-01",
        beaconName: "beacon-root",
        shellId: "1",
        pivotId: "10",
        target: "db@10.0.0.8",
      },
    ],
  },
  {
    hostId: "h2",
    hostName: "app-02",
    platform: "PLATFORM_WINDOWS",
    privileged: false,
    isActiveCluster: false,
    displayedTab: {
      id: "pivot-20",
      kind: "pty",
      hostId: "h2",
      hostName: "app-02",
      beaconName: "beacon-svc",
      shellId: "2",
      pivotId: "20",
      target: "PTY",
    },
    tabs: [
      {
        id: "shell-2",
        kind: "shell",
        hostId: "h2",
        hostName: "app-02",
        beaconName: "beacon-svc",
        shellId: "2",
      },
      {
        id: "pivot-20",
        kind: "pty",
        hostId: "h2",
        hostName: "app-02",
        beaconName: "beacon-svc",
        shellId: "2",
        pivotId: "20",
        target: "PTY",
      },
    ],
  },
];

describe("HostClusterBar", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders flush bottom purple bar, stacked layers even on focused multi-tab clusters, and inline close button on cluster chips", () => {
    const onCloseTab = vi.fn();
    const onFocusTab = vi.fn();

    render(
      <HostClusterBar
        clusters={sampleClusters}
        activeTabId="shell-1"
        revealTabIdRef={{ current: null }}
        launcherOptions={[]}
        openShellIds={new Set(["1", "2"])}
        onFocusTab={onFocusTab}
        onCloseTab={onCloseTab}
        onReorderHosts={vi.fn()}
        onSelectLauncherBeacon={vi.fn()}
      />
    );

    expect(screen.getByTestId("host-cluster-toggle-h1")).toBeInTheDocument();
    expect(screen.getByTestId("cluster-tab-shell-1")).toBeInTheDocument();
    expect(screen.getByTestId("host-cluster-toggle-h2")).toBeInTheDocument();
    expect(screen.getByTestId("cluster-tab-pivot-20")).toBeInTheDocument();

    // Flush bottom purple bar appears below active cluster h1 only
    expect(screen.getByTestId("cluster-active-bar-h1")).toHaveClass("bottom-0", "bg-purple-400");
    expect(screen.queryByTestId("cluster-active-bar-h2")).not.toBeInTheDocument();

    // Stacked depth layers appear on BOTH focused and inactive multi-tab clusters
    expect(screen.getByTestId("cluster-stack-inner-h1")).toBeInTheDocument();
    expect(screen.getByTestId("cluster-stack-inner-h2")).toBeInTheDocument();

    // Close button on cluster chip closes the displayed tab without triggering focus
    const closeActiveGroupBtn = screen.getByTestId("cluster-close-tab-shell-1");
    expect(closeActiveGroupBtn).toBeInTheDocument();
    expect(screen.getByTestId("cluster-close-tab-pivot-20")).toBeInTheDocument();

    fireEvent.click(closeActiveGroupBtn);
    expect(onCloseTab).toHaveBeenCalledWith(expect.objectContaining({ id: "shell-1" }));
    expect(onFocusTab).not.toHaveBeenCalled();

    // Switcher displays thinner outer left purple | bar on active row, no indentation, and omits "Focused" text
    fireEvent.click(screen.getByTestId("host-cluster-toggle-h1"));
    const activeCard = screen.getByTestId("switcher-card-shell-1");
    const inactiveCard = screen.getByTestId("switcher-card-pivot-10");
    expect(activeCard).toHaveClass("border-l-2", "border-l-purple-400", "w-full");
    expect(inactiveCard).toHaveClass("w-full");
    expect(activeCard.style.marginLeft).toBe("");
    expect(inactiveCard.style.marginLeft).toBe("");
    expect(inactiveCard).not.toHaveClass("border-l-purple-400");
    expect(screen.queryByText("Focused")).not.toBeInTheDocument();
  });

  it("quick switches on tab click, opens switcher on host click, keeps menu open on close ×, and never switches on auto-close", () => {
    vi.useFakeTimers();
    const onFocusTab = vi.fn();
    const onCloseTab = vi.fn();

    render(
      <HostClusterBar
        clusters={sampleClusters}
        activeTabId="shell-1"
        revealTabIdRef={{ current: null }}
        launcherOptions={[]}
        openShellIds={new Set(["1", "2"])}
        onFocusTab={onFocusTab}
        onCloseTab={onCloseTab}
        onReorderHosts={vi.fn()}
        onSelectLauncherBeacon={vi.fn()}
      />
    );

    // Quick-switching displayed tab on inactive cluster h2
    fireEvent.click(screen.getByTestId("cluster-tab-pivot-20"));
    expect(onFocusTab).toHaveBeenCalledWith(
      expect.objectContaining({ id: "pivot-20" })
    );
    expect(screen.queryByTestId("host-switcher-popover-h2")).not.toBeInTheDocument();

    onFocusTab.mockClear();

    // Opening switcher on host h1 and clicking close × keeps switcher menu open
    fireEvent.click(screen.getByTestId("host-cluster-toggle-h1"));
    const popover = screen.getByTestId("host-switcher-popover-h1");
    expect(popover).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("switcher-close-tab-pivot-10"));
    expect(onCloseTab).toHaveBeenCalledWith(
      expect.objectContaining({ id: "pivot-10" })
    );
    expect(onFocusTab).not.toHaveBeenCalled();
    expect(screen.getByTestId("host-switcher-popover-h1")).toBeInTheDocument();

    // Mouse leaving switcher closes popover on timeout without switching tab
    fireEvent.mouseLeave(popover);
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(screen.queryByTestId("host-switcher-popover-h1")).not.toBeInTheDocument();
    expect(onFocusTab).not.toHaveBeenCalled();
  });

  it("renders inline Eldritch/PTY/Pivot segmented control in + menu, removes Open/Focus labels, and dispatches mode-specific actions", () => {
    const onSelectLauncherBeacon = vi.fn();
    const onSelectLauncherPty = vi.fn();
    const onSelectLauncherPivotHost = vi.fn();
    render(
      <HostClusterBar
        clusters={sampleClusters}
        activeTabId="shell-1"
        revealTabIdRef={{ current: null }}
        launcherOptions={[
          {
            hostId: "h3",
            hostName: "bastion",
            platform: "PLATFORM_LINUX",
            beaconId: "b9",
            beaconName: "beacon-jump",
            principal: "ubuntu",
            privileged: false,
            transport: "gRPC",
            offline: false,
            existingShellId: "1",
          },
        ]}
        pivotHosts={[
          {
            id: "h3",
            hostId: "h3",
            name: "bastion",
            primaryIP: "10.0.0.10",
            tags: [],
            beaconCount: 1,
            hasOnlineBeacon: true,
            beacons: [
              { id: "b9", name: "beacon-jump", isOnline: true },
            ],
            credentialCount: 0,
            credentials: [],
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
          },
          {
            id: "nh-44",
            networkHostId: "44",
            name: "internal-db",
            ipAddress: "10.0.0.44",
            subnet: "10.0.0.0/24",
            openPorts: [22, 5432],
            tags: [],
            beaconCount: 0,
            hasOnlineBeacon: false,
            beacons: [],
            credentialCount: 1,
            credentials: [],
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
          },
        ]}
        hostShells={[
          {
            id: "1",
            createdAt: "2026-01-01T00:00:00Z",
            beaconId: "b9",
            beaconName: "beacon-jump",
            hostId: "h3",
            hostName: "bastion",
            closedAt: null,
          } as any,
        ]}
        openShellIds={new Set(["1"])}
        onFocusTab={vi.fn()}
        onCloseTab={vi.fn()}
        onReorderHosts={vi.fn()}
        onSelectLauncherBeacon={onSelectLauncherBeacon}
        onSelectLauncherPty={onSelectLauncherPty}
        onSelectLauncherPivotHost={onSelectLauncherPivotHost}
      />
    );

    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    expect(screen.getByTestId("new-tab-launcher-popover")).toBeInTheDocument();
    expect(screen.queryByText("Open")).not.toBeInTheDocument();
    expect(screen.queryByText("Focus")).not.toBeInTheDocument();
    expect(screen.getByTestId("launcher-mode-shell")).toHaveAttribute("aria-pressed", "true");

    // Default (Eldritch) mode triggers new shell
    fireEvent.click(screen.getByTestId("launcher-item-b9"));
    expect(onSelectLauncherBeacon).toHaveBeenCalledWith(
      expect.objectContaining({ beaconId: "b9" })
    );
    expect(screen.queryByTestId("new-tab-launcher-popover")).not.toBeInTheDocument();

    // PTY mode triggers new PTY on beacon
    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    fireEvent.click(screen.getByTestId("launcher-mode-pty"));
    expect(screen.getByTestId("launcher-mode-pty")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("launcher-item-b9"));
    expect(onSelectLauncherPty).toHaveBeenCalledWith(
      expect.objectContaining({ beaconId: "b9" })
    );

    // Pivot mode displays ALL hosts (including beacon hosts) and groups active-session hosts at the top
    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    fireEvent.click(screen.getByTestId("launcher-mode-pivot"));
    const bastionPivotRow = screen.getByTestId("launcher-pivot-host-h3");
    const dbPivotRow = screen.getByTestId("launcher-pivot-host-nh-44");
    expect(bastionPivotRow).toBeInTheDocument();
    expect(dbPivotRow).toBeInTheDocument();
    expect(bastionPivotRow).toHaveAttribute("data-active-session", "true");
    expect(
      bastionPivotRow.compareDocumentPosition(dbPivotRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(dbPivotRow);
    expect(onSelectLauncherPivotHost).toHaveBeenCalledWith(
      expect.objectContaining({ id: "nh-44", ipAddress: "10.0.0.44" })
    );
  });

  it("renders purple lightning bolt in switcher menu for root/SYSTEM/Administrator sessions and omits it on unprivileged sessions", () => {
    const privClusters: HostClusterGroup[] = [
      {
        hostId: "h-mix",
        hostName: "dc-01",
        platform: "PLATFORM_WINDOWS",
        privileged: true,
        isActiveCluster: true,
        displayedTab: {
          id: "shell-priv",
          kind: "shell",
          hostId: "h-mix",
          hostName: "dc-01",
          beaconName: "beacon-sys",
          principal: "NT AUTHORITY\\SYSTEM",
          privileged: true,
          shellId: "1",
        },
        tabs: [
          {
            id: "shell-priv",
            kind: "shell",
            hostId: "h-mix",
            hostName: "dc-01",
            beaconName: "beacon-sys",
            principal: "NT AUTHORITY\\SYSTEM",
            privileged: true,
            shellId: "1",
          },
          {
            id: "pty-admin",
            kind: "pty",
            hostId: "h-mix",
            hostName: "dc-01",
            beaconName: "beacon-admin",
            principal: "Administrator",
            shellId: "2",
            pivotId: "11",
            target: "PTY",
          },
          {
            id: "shell-low",
            kind: "shell",
            hostId: "h-mix",
            hostName: "dc-01",
            beaconName: "beacon-user",
            principal: "www-data",
            privileged: false,
            shellId: "3",
          },
          {
            id: "pivot-root",
            kind: "pivot",
            hostId: "h-mix",
            hostName: "dc-01",
            beaconName: "beacon-user",
            principal: "www-data",
            shellId: "3",
            pivotId: "12",
            target: "root@10.0.0.9:22",
          },
          {
            id: "pivot-db",
            kind: "pivot",
            hostId: "h-mix",
            hostName: "dc-01",
            beaconName: "beacon-sys",
            principal: "NT AUTHORITY\\SYSTEM",
            privileged: true,
            shellId: "1",
            pivotId: "13",
            target: "postgres@10.0.0.10:22",
          },
        ],
      },
    ];

    render(
      <HostClusterBar
        clusters={privClusters}
        activeTabId="shell-priv"
        revealTabIdRef={{ current: null }}
        launcherOptions={[]}
        openShellIds={new Set(["1", "2", "3"])}
        onFocusTab={vi.fn()}
        onCloseTab={vi.fn()}
        onReorderHosts={vi.fn()}
        onSelectLauncherBeacon={vi.fn()}
      />
    );

    // Inline cluster chip tab button should not duplicate a session bolt next to HostPlatformIcon
    expect(
      screen.getByTestId("cluster-tab-shell-priv").querySelector('[data-testid="session-tab-privileged-bolt"]')
    ).toBeNull();

    // Open switcher popover
    fireEvent.click(screen.getByTestId("host-cluster-toggle-h-mix"));

    const privShellBolt = screen
      .getByTestId("switcher-focus-tab-shell-priv")
      .querySelector('[data-testid="session-tab-privileged-bolt"]');
    expect(privShellBolt).not.toBeNull();
    expect(privShellBolt).toHaveClass("text-purple-400", "fill-purple-400");

    const privPtyBolt = screen
      .getByTestId("switcher-focus-tab-pty-admin")
      .querySelector('[data-testid="session-tab-privileged-bolt"]');
    expect(privPtyBolt).not.toBeNull();

    const privPivotBolt = screen
      .getByTestId("switcher-focus-tab-pivot-root")
      .querySelector('[data-testid="session-tab-privileged-bolt"]');
    expect(privPivotBolt).not.toBeNull();

    expect(
      screen
        .getByTestId("switcher-focus-tab-shell-low")
        .querySelector('[data-testid="session-tab-privileged-bolt"]')
    ).toBeNull();

    expect(
      screen
        .getByTestId("switcher-focus-tab-pivot-db")
        .querySelector('[data-testid="session-tab-privileged-bolt"]')
    ).toBeNull();
  });
});
