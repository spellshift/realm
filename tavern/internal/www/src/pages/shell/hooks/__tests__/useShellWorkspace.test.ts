import { describe, it, expect, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  useShellWorkspace,
  WORKSPACE_STORAGE_KEY,
} from "../useShellWorkspace";
import { WorkspaceTab } from "../../utils/workspaceClusterUtils";

const makeTab = (overrides: Partial<WorkspaceTab> = {}): WorkspaceTab => ({
  id: "shell-1",
  kind: "shell",
  hostId: "h1",
  hostName: "web-01",
  beaconName: "beacon-1",
  shellId: "1",
  ...overrides,
});

describe("useShellWorkspace", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("loads persisted tabs and updates localStorage on upsert, focus, rename, reorder, and remove", () => {
    const { result } = renderHook(() => useShellWorkspace());
    expect(result.current.tabs).toEqual([]);
    expect(result.current.activeTab).toBeNull();

    act(() => {
      result.current.upsertTab(makeTab({ id: "shell-1", hostId: "h1", hostName: "web-01", shellId: "1" }));
      result.current.upsertTab(
        makeTab({ id: "pivot-10", kind: "pivot", hostId: "h1", hostName: "web-01", shellId: "1", pivotId: "10", target: "10.0.0.5" })
      );
      result.current.upsertTab(makeTab({ id: "shell-2", hostId: "h2", hostName: "db-01", shellId: "2" }));
    });

    expect(result.current.tabs).toHaveLength(3);
    expect(result.current.activeTabId).toBe("shell-2");
    expect(result.current.clusters.map((c) => c.hostId)).toEqual(["h1", "h2"]);

    act(() => {
      result.current.reorderHosts(["h2", "h1"]);
      result.current.renameTab("pivot-10", "DB Pivot");
      result.current.focusTab("shell-1", { revealInBar: true });
    });

    expect(result.current.clusters.map((c) => c.hostId)).toEqual(["h2", "h1"]);
    expect(result.current.activeTabId).toBe("shell-1");
    expect(result.current.revealTabIdRef.current).toBe("shell-1");
    expect(result.current.tabs.find((t) => t.id === "pivot-10")?.customTitle).toBe("DB Pivot");

    const stored = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY) || "{}");
    expect(stored.activeTabId).toBe("shell-1");
    expect(stored.hostOrder).toEqual(["h2", "h1"]);

    // Closing shell-1 leaves pivot-10 open!
    act(() => {
      result.current.removeTab("shell-1");
    });
    expect(result.current.tabs.map((t) => t.id)).toEqual(["pivot-10", "shell-2"]);
    expect(result.current.activeTabId).toBe("pivot-10");
  });

  it("updates tab metadata across hostId transitions cleanly", () => {
    const { result } = renderHook(() => useShellWorkspace());
    act(() => {
      result.current.upsertTab(
        makeTab({ id: "shell-42", hostId: "shell-host-42", hostName: "Shell #42", shellId: "42" })
      );
    });

    act(() => {
      result.current.updateTabMetadata("shell-42", {
        hostId: "host-real-7",
        hostName: "app-prod-01",
        beaconName: "beacon-root",
        privileged: true,
      });
    });

    expect(result.current.clusters).toHaveLength(1);
    expect(result.current.clusters[0].hostId).toBe("host-real-7");
    expect(result.current.clusters[0].hostName).toBe("app-prod-01");
    expect(result.current.clusters[0].privileged).toBe(true);
  });

  it("removes all tabs and empty host clusters for a missing shell via removeTabsByShellId", () => {
    const { result } = renderHook(() => useShellWorkspace());
    act(() => {
      result.current.upsertTab(makeTab({ id: "shell-10", hostId: "h1", hostName: "web-01", shellId: "10" }));
      result.current.upsertTab(makeTab({ id: "pivot-11", kind: "pivot", hostId: "h1", hostName: "web-01", shellId: "10", pivotId: "11", target: "10.0.0.5" }));
      result.current.upsertTab(makeTab({ id: "shell-20", hostId: "h2", hostName: "db-02", shellId: "20" }));
    });

    act(() => {
      result.current.focusTab("shell-10");
      result.current.removeTabsByShellId("10");
    });

    expect(result.current.tabs.map((t) => t.id)).toEqual(["shell-20"]);
    expect(result.current.clusters.map((c) => c.hostId)).toEqual(["h2"]);
    expect(result.current.activeTabId).toBe("shell-20");
  });

  it("preserves persisted metadata on placeholder upsert when preserveExisting is true", () => {
    const { result } = renderHook(() => useShellWorkspace());
    act(() => {
      result.current.upsertTab(
        makeTab({
          id: "shell-42",
          hostId: "10",
          hostName: "web-01",
          beaconName: "beacon-web",
          shellId: "42",
        })
      );
      result.current.upsertTab(
        makeTab({
          id: "shell-77",
          hostId: "20",
          hostName: "db-02",
          beaconName: "beacon-db",
          shellId: "77",
        })
      );
    });

    act(() => {
      result.current.upsertTab(
        makeTab({
          id: "shell-42",
          hostId: "shell-host-42",
          hostName: "Shell #42",
          beaconName: "Shell #42",
          shellId: "42",
        }),
        { focus: true, revealInBar: true, preserveExisting: true }
      );
    });

    expect(result.current.activeTabId).toBe("shell-42");
    expect(result.current.clusters.map((c) => c.hostId)).toEqual(["10", "20"]);
    expect(result.current.activeTab?.hostName).toBe("web-01");
    expect(result.current.activeTab?.beaconName).toBe("beacon-web");
  });
});
