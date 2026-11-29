import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import ShellEmptyLanding from "../ShellEmptyLanding";
import { LauncherBeaconOption } from "../../utils/workspaceClusterUtils";
import { KnowledgeHostItem } from "../../hooks/useShellData";

const sampleOptions: LauncherBeaconOption[] = [
  {
    hostId: "h1",
    hostName: "web-01",
    hostIp: "10.1.0.5",
    platform: "PLATFORM_LINUX",
    privileged: true,
    beaconId: "b1",
    beaconName: "beacon-root",
    principal: "root",
    transport: "GRPC",
    offline: false,
  },
];

const samplePivotHosts: KnowledgeHostItem[] = [
  {
    id: "nh1",
    networkHostId: "nh1",
    name: "db-01",
    hostname: "db-01",
    primaryIP: "10.1.0.20",
    ipAddress: "10.1.0.20",
    subnet: "10.1.0.0/24",
    openPorts: [22],
    tags: [],
    beaconCount: 0,
    beacons: [],
    credentialCount: 0,
    credentials: [],
    isCurrentHost: false,
    sharedTags: [],
    sameSubnet: true,
    isReachable: true,
  },
];

describe("ShellEmptyLanding", () => {
  it("renders 'Open a new shell' with + button and reuses NewTabLauncherPopover to start shells, PTYs, or pivots", () => {
    const onSelectBeacon = vi.fn();
    const onSelectPty = vi.fn();
    const onSelectPivotHost = vi.fn();
    const onCreateNetworkHost = vi.fn();

    render(
      <ShellEmptyLanding
        options={sampleOptions}
        pivotHosts={samplePivotHosts}
        openShellIds={new Set()}
        onSelectBeacon={onSelectBeacon}
        onSelectPty={onSelectPty}
        onSelectPivotHost={onSelectPivotHost}
        onCreateNetworkHost={onCreateNetworkHost}
      />
    );

    expect(screen.getByTestId("shell-empty-landing")).toBeInTheDocument();
    expect(screen.getByText("Open a new shell")).toBeInTheDocument();
    expect(screen.queryByTestId("landing-beacon-search")).not.toBeInTheDocument();

    const launcherBtn = screen.getByTestId("landing-open-launcher-btn");
    expect(launcherBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("new-tab-launcher-popover")).not.toBeInTheDocument();

    // Opening + reveals the reused NewTabLauncherPopover
    fireEvent.click(launcherBtn);
    expect(launcherBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("new-tab-launcher-popover")).toBeInTheDocument();
    expect(screen.getByTestId("launcher-mode-shell")).toBeInTheDocument();
    expect(screen.getByTestId("launcher-mode-pty")).toBeInTheDocument();
    expect(screen.getByTestId("launcher-mode-pivot")).toBeInTheDocument();

    // Selecting a beacon launches an Eldritch shell and closes popover
    fireEvent.click(screen.getByTestId("launcher-item-b1"));
    expect(onSelectBeacon).toHaveBeenCalledWith(
      expect.objectContaining({ beaconId: "b1", beaconName: "beacon-root" })
    );
    expect(screen.queryByTestId("new-tab-launcher-popover")).not.toBeInTheDocument();

    // Reopening and switching to Pivot mode lets user pick hosts from the same + menu
    fireEvent.click(launcherBtn);
    fireEvent.click(screen.getByTestId("launcher-mode-pivot"));
    fireEvent.click(screen.getByTestId("launcher-pivot-host-nh1"));
    expect(onSelectPivotHost).toHaveBeenCalledWith(
      expect.objectContaining({ id: "nh1", name: "db-01" })
    );

    // Clicking outside closes the launcher popover
    fireEvent.click(launcherBtn);
    expect(screen.getByTestId("new-tab-launcher-popover")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("new-tab-launcher-popover")).not.toBeInTheDocument();
  });
});
