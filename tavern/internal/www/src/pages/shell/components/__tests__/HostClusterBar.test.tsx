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

  it("renders active & stacked inactive host clusters without close buttons on cluster chips", () => {
    render(
      <HostClusterBar
        clusters={sampleClusters}
        activeTabId="shell-1"
        revealTabIdRef={{ current: null }}
        launcherOptions={[]}
        openShellIds={new Set(["1", "2"])}
        onFocusTab={vi.fn()}
        onCloseTab={vi.fn()}
        onReorderHosts={vi.fn()}
        onSelectLauncherBeacon={vi.fn()}
      />
    );

    expect(screen.getByTestId("host-cluster-toggle-h1")).toBeInTheDocument();
    expect(screen.getByTestId("cluster-tab-shell-1")).toBeInTheDocument();
    expect(screen.getByTestId("host-cluster-toggle-h2")).toBeInTheDocument();
    expect(screen.getByTestId("cluster-tab-pivot-20")).toBeInTheDocument();

    // Stacked depth layers appear only on inactive multi-tab host cluster
    expect(screen.queryByTestId("cluster-stack-inner-h1")).not.toBeInTheDocument();
    expect(screen.getByTestId("cluster-stack-inner-h2")).toBeInTheDocument();

    // No close/minimize buttons rendered inline on cluster strip chips
    expect(screen.queryByLabelText(/Minimize/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId("switcher-close-tab-shell-1")).not.toBeInTheDocument();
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

  it("opens launcher popover on + click and launches selected beacon", () => {
    const onSelectLauncherBeacon = vi.fn();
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
          },
        ]}
        openShellIds={new Set(["1"])}
        onFocusTab={vi.fn()}
        onCloseTab={vi.fn()}
        onReorderHosts={vi.fn()}
        onSelectLauncherBeacon={onSelectLauncherBeacon}
      />
    );

    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    expect(screen.getByTestId("new-tab-launcher-popover")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("launcher-item-b9"));
    expect(onSelectLauncherBeacon).toHaveBeenCalledWith(
      expect.objectContaining({ beaconId: "b9" })
    );
    expect(screen.queryByTestId("new-tab-launcher-popover")).not.toBeInTheDocument();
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
