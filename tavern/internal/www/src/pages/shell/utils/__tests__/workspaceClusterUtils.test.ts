import { describe, it, expect } from "vitest";
import {
  buildHostClusters,
  buildLauncherOptions,
  buildLauncherPivotHosts,
  buildPivotPrefillForHost,
  getHostDisplayedTab,
  getWorkspaceTabUri,
  hostHasActiveBeacon,
  isMissingNodeError,
  isWorkspaceTabPrivileged,
  sortHostTabs,
  WorkspaceTab,
} from "../workspaceClusterUtils";

const makeTab = (overrides: Partial<WorkspaceTab> = {}): WorkspaceTab => ({
  id: "shell-1",
  kind: "shell",
  hostId: "h1",
  hostName: "web-01",
  beaconName: "beacon-1",
  shellId: "1",
  ...overrides,
});

describe("workspaceClusterUtils", () => {
  it("sortHostTabs orders shells before pty and pivot tabs", () => {
    const sorted = sortHostTabs([
      makeTab({ id: "pivot-9", kind: "pivot", shellId: "1", pivotId: "9", createdAt: "2026-01-01T00:02:00Z" }),
      makeTab({ id: "pty-5", kind: "pty", shellId: "1", pivotId: "5", createdAt: "2026-01-01T00:01:00Z" }),
      makeTab({ id: "shell-1", kind: "shell", shellId: "1", createdAt: "2026-01-01T00:03:00Z" }),
    ]);

    expect(sorted.map((t) => t.id)).toEqual(["shell-1", "pty-5", "pivot-9"]);
  });

  it("getHostDisplayedTab prefers active tab on host, then last focused tab on host, then first sorted", () => {
    const shell = makeTab({ id: "shell-1", kind: "shell" });
    const pty = makeTab({ id: "pivot-2", kind: "pty", pivotId: "2" });
    const ssh = makeTab({ id: "pivot-3", kind: "pivot", pivotId: "3" });
    const hostTabs = [shell, pty, ssh];

    expect(getHostDisplayedTab("h1", hostTabs, "pivot-3", { h1: "pivot-2" })?.id).toBe("pivot-3");
    expect(getHostDisplayedTab("h1", hostTabs, "other-host-tab", { h1: "pivot-2" })?.id).toBe("pivot-2");
    expect(getHostDisplayedTab("h1", hostTabs, "other-host-tab", {})?.id).toBe("shell-1");
  });

  it("buildHostClusters groups tabs by hostOrder, keeps displayedTab per host, and detects host privilege", () => {
    const tabs: WorkspaceTab[] = [
      makeTab({ id: "shell-1", hostId: "h1", hostName: "alpha", beaconName: "user-beacon", privileged: false }),
      makeTab({ id: "pivot-10", kind: "pivot", hostId: "h1", hostName: "alpha", shellId: "1", pivotId: "10", privileged: true }),
      makeTab({ id: "shell-2", hostId: "h2", hostName: "db-01", beaconName: "svc-beacon", privileged: false }),
    ];

    const clusters = buildHostClusters(tabs, "shell-2", ["h2", "h1"], { h1: "pivot-10" });
    expect(clusters.map((c) => c.hostId)).toEqual(["h2", "h1"]);
    expect(clusters[0].isActiveCluster).toBe(true);
    expect(clusters[0].displayedTab.id).toBe("shell-2");
    expect(clusters[1].isActiveCluster).toBe(false);
    expect(clusters[1].privileged).toBe(true);
    expect(clusters[1].displayedTab.id).toBe("pivot-10");
  });

  it("getWorkspaceTabUri formats /shells routes accurately", () => {
    expect(getWorkspaceTabUri(null)).toBe("/shells");
    expect(getWorkspaceTabUri(makeTab({ kind: "shell", shellId: "42" }))).toBe("/shells/42");
    expect(
      getWorkspaceTabUri(makeTab({ kind: "pivot", shellId: "42", pivotId: "99" }))
    ).toBe("/shells/42?pivotId=99");
  });

  it("buildLauncherOptions binds existing open shells with active portals and prioritizes hosts with active shells, PTYs, or pivots", () => {
    const options = buildLauncherOptions(
      [
        {
          id: "h-idle",
          hostId: "h-idle",
          name: "alpha-idle-root",
          platform: "PLATFORM_LINUX",
          primaryIP: "10.0.0.5",
          beacons: [
            { id: "b-idle", name: "idle-root", principal: "root", transport: "TRANSPORT_GRPC", isOnline: true },
          ],
        } as any,
        {
          id: "h1",
          hostId: "h1",
          name: "zebra-box",
          platform: "PLATFORM_LINUX",
          primaryIP: "10.0.0.1",
          beacons: [
            { id: "b1", name: "regular", principal: "www-data", transport: "TRANSPORT_HTTP", isOnline: true },
            { id: "b2", name: "root-b", principal: "root", transport: "TRANSPORT_GRPC", isOnline: true },
          ],
        } as any,
        {
          id: "h-pty",
          hostId: "h-pty",
          name: "mid-pty-box",
          platform: "PLATFORM_LINUX",
          primaryIP: "10.0.0.9",
          beacons: [
            { id: "b-pty", name: "pty-b", principal: "ops", transport: "TRANSPORT_GRPC", isOnline: true },
          ],
        } as any,
        {
          id: "h2",
          hostId: "h2",
          name: "alpha-offline",
          platform: "PLATFORM_WINDOWS",
          beacons: [
            { id: "b3", name: "win-off", principal: "SYSTEM", transport: "TRANSPORT_DNS", isOnline: false },
          ],
        } as any,
      ],
      [
        { id: "101", beaconId: "b2", closedAt: null, portalId: 9 } as any,
        { id: "100", beaconId: "b1", closedAt: "2026-01-01T00:00:00Z" } as any,
      ],
      [
        { id: "piv-pty-9", kind: "PTY", destination: "pty", closedAt: null, hostId: "h-pty", shellId: "999" } as any,
      ]
    );

    expect(options.map((o) => o.beaconId)).toEqual(["b2", "b-pty", "b1", "b-idle", "b3"]);
    const b2Opt = options.find((o) => o.beaconId === "b2")!;
    const b1Opt = options.find((o) => o.beaconId === "b1")!;
    const bIdleOpt = options.find((o) => o.beaconId === "b-idle")!;
    const b3Opt = options.find((o) => o.beaconId === "b3")!;
    expect(b2Opt.existingShellId).toBe("101");
    expect(b2Opt.existingPortalId).toBe(9);
    expect(b2Opt.hasActiveSession).toBe(true);
    expect(b1Opt.existingShellId).toBeUndefined();
    expect(b1Opt.hasActiveSession).toBe(true);
    expect(bIdleOpt.hasActiveSession).toBe(false);
    expect(b3Opt.offline).toBe(true);
  });

  it("buildLauncherPivotHosts shows all hosts (including active-beacon and unreachable hosts), groups active sessions first, and buildPivotPrefillForHost populates target, port, cred, and hostId", () => {
    const hosts = [
      {
        id: "h-live",
        hostId: "h-live",
        name: "live-host",
        ipAddress: "10.0.0.10",
        hasOnlineBeacon: true,
        beacons: [{ id: "b1", name: "b1", isOnline: true }],
        credentials: [],
        openPorts: [22],
      },
      {
        id: "nh-20",
        networkHostId: "20",
        name: "db-target",
        ipAddress: "10.0.0.20",
        hasOnlineBeacon: false,
        beacons: [],
        openPorts: [2222, 5432],
        sameSubnet: true,
        isReachable: true,
        credentials: [],
      },
      {
        id: "h-dead-beacon",
        hostId: "h-dead-beacon",
        name: "dead-host",
        primaryIP: "10.0.0.30",
        hasOnlineBeacon: false,
        beacons: [{ id: "b2", name: "b2", isOnline: false }],
        openPorts: [],
        credentials: [],
      },
      {
        id: "nh-remote",
        networkHostId: "99",
        name: "remote-subnet-host",
        ipAddress: "192.168.99.50",
        hasOnlineBeacon: false,
        beacons: [],
        openPorts: [],
        sameSubnet: false,
        isReachable: false,
        credentials: [],
      },
    ] as any[];

    expect(hostHasActiveBeacon(hosts[0])).toBe(true);
    expect(hostHasActiveBeacon(hosts[1])).toBe(false);
    expect(hostHasActiveBeacon(hosts[2])).toBe(false);

    const pivotHosts = buildLauncherPivotHosts(
      hosts,
      [{ id: "s-1", hostId: "h-live", beaconId: "b1", closedAt: null } as any],
      [{ id: "p-1", kind: "SSH", destination: "ops@192.168.99.50:22", closedAt: null } as any]
    );
    // Both hosts with active sessions (h-live via shell, nh-remote via active pivot) group at the top, and unreachable hosts remain visible
    expect(pivotHosts.map((h) => h.id)).toEqual(["h-live", "nh-remote", "nh-20", "h-dead-beacon"]);

    const prefillWithCred = buildPivotPrefillForHost(hosts[1], [
      {
        id: "c-20",
        principal: "deploy",
        kind: "KIND_SSH_KEY",
        secret: "---KEY---",
        createdAt: "2026-01-01T00:00:00Z",
        hostId: "nh-20",
        hostName: "db-target",
        hostPrimaryIP: "10.0.0.20",
        isCurrentHost: false,
      },
    ]);
    expect(prefillWithCred).toEqual({
      target: "deploy@10.0.0.20:2222",
      credentialId: "c-20",
      hostId: "nh-20",
    });

    const prefillNoCred = buildPivotPrefillForHost(hosts[2], []);
    expect(prefillNoCred).toEqual({
      target: "10.0.0.30:22",
      credentialId: undefined,
      hostId: "h-dead-beacon",
    });
  });

  it("isWorkspaceTabPrivileged identifies root, SYSTEM, Administrator, and privileged SSH pivot users", () => {
    expect(isWorkspaceTabPrivileged(makeTab({ principal: "root" }))).toBe(true);
    expect(isWorkspaceTabPrivileged(makeTab({ principal: "NT AUTHORITY\\SYSTEM" }))).toBe(true);
    expect(isWorkspaceTabPrivileged(makeTab({ principal: "Administrator" }))).toBe(true);
    expect(isWorkspaceTabPrivileged(makeTab({ principal: "admin" }))).toBe(true);
    expect(isWorkspaceTabPrivileged(makeTab({ principal: "www-data", privileged: false }))).toBe(false);
    expect(
      isWorkspaceTabPrivileged(
        makeTab({ kind: "pivot", principal: "www-data", target: "root@10.0.0.5:22" })
      )
    ).toBe(true);
    expect(
      isWorkspaceTabPrivileged(
        makeTab({ kind: "pivot", principal: "root", privileged: true, target: "postgres@10.0.0.5:22" })
      )
    ).toBe(false);
  });

  it("isMissingNodeError recognizes global node resolution and not-found GraphQL errors", () => {
    expect(
      isMissingNodeError(
        new Error("Could not resolve to a node with the global id of '103079215111'")
      )
    ).toBe(true);
    expect(
      isMissingNodeError({
        graphQLErrors: [{ message: "ent: shell not found" }],
      })
    ).toBe(true);
    expect(isMissingNodeError(new Error("Network error: ECONNREFUSED"))).toBe(false);
    expect(isMissingNodeError(null)).toBe(false);
  });
});
