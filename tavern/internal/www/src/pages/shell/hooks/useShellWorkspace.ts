import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildHostClusters,
  createPivotTabId,
  createShellTabId,
  HostClusterGroup,
  sortHostTabs,
  WorkspaceTab,
} from "../utils/workspaceClusterUtils";

export const WORKSPACE_STORAGE_KEY = "tavern_shell_workspace_v1";

export interface PersistedWorkspaceState {
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  hostOrder: string[];
  hostFocusedTab: Record<string, string>;
}

const EMPTY_WORKSPACE: PersistedWorkspaceState = {
  tabs: [],
  activeTabId: null,
  hostOrder: [],
  hostFocusedTab: {},
};

export function loadPersistedWorkspace(): PersistedWorkspaceState {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return EMPTY_WORKSPACE;
  }
  try {
    const raw = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return EMPTY_WORKSPACE;
    const parsed = JSON.parse(raw);
    const tabs: WorkspaceTab[] = Array.isArray(parsed?.tabs)
      ? parsed.tabs.filter((t: any) => t && t.id && t.shellId)
      : [];
    const hostOrder: string[] = Array.isArray(parsed?.hostOrder)
      ? parsed.hostOrder.map(String)
      : [];
    const hostFocusedTab: Record<string, string> =
      parsed?.hostFocusedTab && typeof parsed.hostFocusedTab === "object"
        ? parsed.hostFocusedTab
        : {};
    const validActive =
      parsed?.activeTabId && tabs.some((t) => t.id === parsed.activeTabId)
        ? String(parsed.activeTabId)
        : tabs[tabs.length - 1]?.id || null;

    return {
      tabs,
      activeTabId: validActive,
      hostOrder,
      hostFocusedTab,
    };
  } catch {
    return EMPTY_WORKSPACE;
  }
}

export function savePersistedWorkspace(ws: PersistedWorkspaceState): void {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(ws));
  } catch {
    // Ignore storage quota or serialization errors
  }
}

export function findMatchingTab(
  tabs: WorkspaceTab[],
  candidate: { id?: string; kind?: string; shellId?: string; pivotId?: string }
): WorkspaceTab | undefined {
  if (candidate.pivotId) {
    const pid = String(candidate.pivotId);
    const detId = createPivotTabId(pid);
    return tabs.find((t) => String(t.pivotId) === pid || t.id === detId);
  }
  if (candidate.kind === "shell" && candidate.shellId) {
    const sid = String(candidate.shellId);
    const detId = createShellTabId(sid);
    return tabs.find(
      (t) => t.kind === "shell" && (String(t.shellId) === sid || t.id === detId)
    );
  }
  if (candidate.id) {
    return tabs.find((t) => t.id === candidate.id);
  }
  return undefined;
}

export function useShellWorkspace() {
  const [workspace, setWorkspace] = useState<PersistedWorkspaceState>(() => loadPersistedWorkspace());
  const revealTabIdRef = useRef<string | null>(null);

  const commitWorkspace = useCallback(
    (updater: (prev: PersistedWorkspaceState) => PersistedWorkspaceState) => {
      setWorkspace((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        savePersistedWorkspace(next);
        return next;
      });
    },
    []
  );

  // Sync changes made in other same-origin tabs (e.g. target=_blank links)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleStorage = (e: StorageEvent) => {
      if (e.key !== WORKSPACE_STORAGE_KEY) return;
      const external = loadPersistedWorkspace();
      setWorkspace((prev) => {
        const externalById = new Map(external.tabs.map((t) => [t.id, t]));
        const mergedTabs: WorkspaceTab[] = [];
        const seen = new Set<string>();

        // Keep surviving local tabs updated from external state
        for (const t of prev.tabs) {
          const updated = externalById.get(t.id);
          if (updated) {
            mergedTabs.push(updated);
            seen.add(t.id);
          }
        }
        // Include newly added tabs from external tab
        for (const t of external.tabs) {
          if (!seen.has(t.id)) {
            mergedTabs.push(t);
            seen.add(t.id);
          }
        }

        const nextHostOrder =
          external.hostOrder.length > 0 ? external.hostOrder : prev.hostOrder;
        const nextFocused = { ...prev.hostFocusedTab, ...external.hostFocusedTab };
        const nextActiveId =
          prev.activeTabId && mergedTabs.some((t) => t.id === prev.activeTabId)
            ? prev.activeTabId
            : external.activeTabId && mergedTabs.some((t) => t.id === external.activeTabId)
            ? external.activeTabId
            : mergedTabs[mergedTabs.length - 1]?.id || null;

        return {
          tabs: mergedTabs,
          activeTabId: nextActiveId,
          hostOrder: nextHostOrder,
          hostFocusedTab: nextFocused,
        };
      });
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const focusTab = useCallback(
    (tabId: string, opts: { revealInBar?: boolean } = {}) => {
      commitWorkspace((prev) => {
        const target = prev.tabs.find((t) => t.id === tabId);
        if (!target) return prev;
        if (opts.revealInBar) {
          revealTabIdRef.current = target.id;
        }
        return {
          ...prev,
          activeTabId: target.id,
          hostFocusedTab: {
            ...prev.hostFocusedTab,
            [target.hostId]: target.id,
          },
        };
      });
    },
    [commitWorkspace]
  );

  const upsertTab = useCallback(
    (
      tab: WorkspaceTab,
      opts: { focus?: boolean; revealInBar?: boolean; preserveExisting?: boolean } = {}
    ): string => {
      let resolvedId = tab.id;
      commitWorkspace((prev) => {
        const existing = findMatchingTab(prev.tabs, tab);
        if (existing) {
          resolvedId = existing.id;
          const mergedTab: WorkspaceTab = opts.preserveExisting
            ? existing
            : {
                ...existing,
                ...tab,
                id: existing.id,
                customTitle: tab.customTitle ?? existing.customTitle,
                portalId: tab.portalId ?? existing.portalId,
                pivotId: tab.pivotId ?? existing.pivotId,
              };
          const nextTabs =
            mergedTab === existing
              ? prev.tabs
              : prev.tabs.map((t) => (t.id === existing.id ? mergedTab : t));
          const shouldFocus = opts.focus !== false;
          if (shouldFocus && opts.revealInBar) {
            revealTabIdRef.current = existing.id;
          }
          return {
            ...prev,
            tabs: nextTabs,
            activeTabId: shouldFocus ? existing.id : prev.activeTabId,
            hostOrder: prev.hostOrder.includes(mergedTab.hostId)
              ? prev.hostOrder
              : [...prev.hostOrder, mergedTab.hostId],
            hostFocusedTab: shouldFocus
              ? { ...prev.hostFocusedTab, [mergedTab.hostId]: existing.id }
              : prev.hostFocusedTab,
          };
        }

        const shouldFocus = opts.focus !== false;
        if (shouldFocus && opts.revealInBar) {
          revealTabIdRef.current = tab.id;
        }
        return {
          ...prev,
          tabs: [...prev.tabs, tab],
          activeTabId: shouldFocus ? tab.id : prev.activeTabId,
          hostOrder: prev.hostOrder.includes(tab.hostId)
            ? prev.hostOrder
            : [...prev.hostOrder, tab.hostId],
          hostFocusedTab: shouldFocus
            ? { ...prev.hostFocusedTab, [tab.hostId]: tab.id }
            : prev.hostFocusedTab,
        };
      });
      return resolvedId;
    },
    [commitWorkspace]
  );

  const bindPivotIdToTab = useCallback(
    (tabId: string, pivotId: string, meta?: { target?: string; customTitle?: string }) => {
      const pidStr = String(pivotId);
      commitWorkspace((prev) => {
        const existingOther = prev.tabs.find(
          (t) => t.id !== tabId && (String(t.pivotId) === pidStr || t.id === createPivotTabId(pidStr))
        );
        const filtered = existingOther
          ? prev.tabs.filter((t) => t.id !== existingOther.id)
          : prev.tabs;

        let changed = Boolean(existingOther);
        const nextTabs = filtered.map((t) => {
          if (t.id !== tabId) return t;
          changed = true;
          return {
            ...t,
            pivotId: pidStr,
            target: meta?.target && meta.target !== "PTY" ? meta.target : t.target,
            customTitle: meta?.customTitle ?? t.customTitle,
          };
        });
        if (!changed) return prev;
        return { ...prev, tabs: nextTabs };
      });
    },
    [commitWorkspace]
  );

  const removeTab = useCallback(
    (tabId: string) => {
      commitWorkspace((prev) => {
        const removed = prev.tabs.find((t) => t.id === tabId);
        if (!removed) return prev;

        const nextTabs = prev.tabs.filter((t) => t.id !== tabId);
        const sameHostRemaining = sortHostTabs(
          nextTabs.filter((t) => t.hostId === removed.hostId)
        );
        const nextHostOrder =
          sameHostRemaining.length > 0
            ? prev.hostOrder
            : prev.hostOrder.filter((id) => id !== removed.hostId);

        const nextHostFocused = { ...prev.hostFocusedTab };
        if (nextHostFocused[removed.hostId] === tabId) {
          if (sameHostRemaining[0]) {
            nextHostFocused[removed.hostId] = sameHostRemaining[0].id;
          } else {
            delete nextHostFocused[removed.hostId];
          }
        }

        let nextActiveId = prev.activeTabId;
        if (prev.activeTabId === tabId) {
          nextActiveId = sameHostRemaining[0]?.id || nextTabs[0]?.id || null;
          if (nextActiveId) {
            const nextActive = nextTabs.find((t) => t.id === nextActiveId);
            if (nextActive) {
              nextHostFocused[nextActive.hostId] = nextActive.id;
            }
          }
        }

        return {
          tabs: nextTabs,
          activeTabId: nextActiveId,
          hostOrder: nextHostOrder,
          hostFocusedTab: nextHostFocused,
        };
      });
    },
    [commitWorkspace]
  );

  const removeTabsByShellId = useCallback(
    (shellId: string) => {
      const targetSid = String(shellId);
      commitWorkspace((prev) => {
        const toRemove = prev.tabs.filter((t) => String(t.shellId) === targetSid);
        if (toRemove.length === 0) return prev;
        const removeIds = new Set(toRemove.map((t) => t.id));
        const nextTabs = prev.tabs.filter((t) => !removeIds.has(t.id));

        const nextHostOrder = prev.hostOrder.filter((hostId) =>
          nextTabs.some((t) => t.hostId === hostId)
        );
        const nextHostFocused: Record<string, string> = {};
        for (const [hostId, focusedId] of Object.entries(prev.hostFocusedTab)) {
          const remaining = sortHostTabs(nextTabs.filter((t) => t.hostId === hostId));
          if (remaining.length === 0) continue;
          nextHostFocused[hostId] = remaining.some((t) => t.id === focusedId)
            ? focusedId
            : remaining[0].id;
        }

        let nextActiveId = prev.activeTabId;
        if (nextActiveId && removeIds.has(nextActiveId)) {
          nextActiveId = nextTabs[0]?.id || null;
          if (nextActiveId) {
            const nextActive = nextTabs.find((t) => t.id === nextActiveId);
            if (nextActive) {
              nextHostFocused[nextActive.hostId] = nextActive.id;
            }
          }
        }

        return {
          tabs: nextTabs,
          activeTabId: nextActiveId,
          hostOrder: nextHostOrder,
          hostFocusedTab: nextHostFocused,
        };
      });
    },
    [commitWorkspace]
  );

  const reorderHosts = useCallback(
    (orderedHostIds: string[]) => {
      commitWorkspace((prev) => ({
        ...prev,
        hostOrder: orderedHostIds,
      }));
    },
    [commitWorkspace]
  );

  const renameTab = useCallback(
    (tabId: string, customTitle?: string) => {
      const trimmed = customTitle?.trim() || undefined;
      commitWorkspace((prev) => ({
        ...prev,
        tabs: prev.tabs.map((t) => (t.id === tabId ? { ...t, customTitle: trimmed } : t)),
      }));
    },
    [commitWorkspace]
  );

  const updateTabMetadata = useCallback(
    (
      tabId: string,
      patch: Partial<
        Pick<
          WorkspaceTab,
          | "hostId"
          | "hostName"
          | "hostIp"
          | "platform"
          | "beaconId"
          | "beaconName"
          | "principal"
          | "privileged"
          | "transport"
          | "portalId"
          | "portalActive"
          | "closedAt"
          | "offline"
          | "target"
        >
      >
    ) => {
      commitWorkspace((prev) => {
        const existing = prev.tabs.find((t) => t.id === tabId);
        if (!existing) return prev;
        let hasDiff = false;
        for (const [k, v] of Object.entries(patch)) {
          if ((existing as any)[k] !== v) {
            hasDiff = true;
            break;
          }
        }
        if (!hasDiff) return prev;

        const oldHostId = existing.hostId;
        const newHostId = patch.hostId || oldHostId;
        const updatedTab: WorkspaceTab = { ...existing, ...patch };
        const nextTabs = prev.tabs.map((t) => (t.id === tabId ? updatedTab : t));

        let nextHostOrder = prev.hostOrder;
        const nextFocused = { ...prev.hostFocusedTab };
        if (newHostId !== oldHostId) {
          const oldStillHasTabs = nextTabs.some((t) => t.hostId === oldHostId);
          nextHostOrder = prev.hostOrder
            .map((id) => (id === oldHostId && !oldStillHasTabs ? newHostId : id))
            .filter((id, i, arr) => arr.indexOf(id) === i);
          if (!nextHostOrder.includes(newHostId)) {
            nextHostOrder = [...nextHostOrder, newHostId];
          }
          if (nextFocused[oldHostId] === tabId) {
            delete nextFocused[oldHostId];
            nextFocused[newHostId] = tabId;
          }
        }

        return {
          ...prev,
          tabs: nextTabs,
          hostOrder: nextHostOrder,
          hostFocusedTab: nextFocused,
        };
      });
    },
    [commitWorkspace]
  );

  const clusters: HostClusterGroup[] = useMemo(
    () =>
      buildHostClusters(
        workspace.tabs,
        workspace.activeTabId,
        workspace.hostOrder,
        workspace.hostFocusedTab
      ),
    [workspace.tabs, workspace.activeTabId, workspace.hostOrder, workspace.hostFocusedTab]
  );

  const activeTab: WorkspaceTab | null = useMemo(
    () => workspace.tabs.find((t) => t.id === workspace.activeTabId) || null,
    [workspace.tabs, workspace.activeTabId]
  );

  return {
    tabs: workspace.tabs,
    activeTabId: workspace.activeTabId,
    activeTab,
    hostOrder: workspace.hostOrder,
    hostFocusedTab: workspace.hostFocusedTab,
    clusters,
    revealTabIdRef,
    focusTab,
    upsertTab,
    bindPivotIdToTab,
    removeTab,
    removeTabsByShellId,
    reorderHosts,
    renameTab,
    updateTabMetadata,
  };
}
