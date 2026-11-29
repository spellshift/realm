import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@apollo/client";
import { GET_SHELL_TOMES, GET_WORKSPACE_HOSTS } from "../graphql";
import {
  buildUnifiedGraphData,
  hasPivotActivity,
  isBeaconOnline,
} from "../utils/networkGraphUtils";
import {
  buildLauncherOptions,
  buildPivotTabFromGraphPivot,
  buildShellTabFromGraphShell,
  LauncherBeaconOption,
  WorkspaceTab,
} from "../utils/workspaceClusterUtils";
import { isPrivilegedPrincipal } from "../../../components/hosts-tree/hostsTreeUtils";
import {
  KnowledgeCredentialItem,
  KnowledgeHostItem,
  KnowledgeShellItem,
  ShellPivotItem,
  ShellTaskItem,
  ShellTomeItem,
} from "./useShellData";

export interface LandingServerShell {
  id: string;
  hostId: string;
  hostName: string;
  hostIp?: string;
  platform?: string;
  beaconName: string;
  principal?: string;
  privileged?: boolean;
  transport?: string;
  createdAt?: string;
  offline?: boolean;
}

export interface LandingServerPivot {
  id: string;
  shellId: string;
  hostId: string;
  hostName: string;
  platform?: string;
  beaconName: string;
  kind: string;
  destination?: string;
  createdAt?: string;
}

const EMPTY_PIVOTS: ShellPivotItem[] = [];
const EMPTY_TASKS: ShellTaskItem[] = [];

export interface UseWorkspaceDataOptions {
  activeHostId?: string;
  activeShellId?: string;
  activeShellData?: any;
  activeShellPivots?: ShellPivotItem[];
  activeShellTasks?: ShellTaskItem[];
}

export function useWorkspaceData({
  activeHostId,
  activeShellId,
  activeShellData,
  activeShellPivots = EMPTY_PIVOTS,
  activeShellTasks = EMPTY_TASKS,
}: UseWorkspaceDataOptions = {}) {
  const {
    data: workspaceData,
    loading: workspaceLoading,
    error: workspaceError,
    refetch: refetchWorkspace,
  } = useQuery(GET_WORKSPACE_HOSTS, {
    pollInterval: 3000,
    fetchPolicy: "cache-and-network",
  });

  const { data: tomesData, refetch: refetchTomes } = useQuery(GET_SHELL_TOMES, {
    fetchPolicy: "cache-and-network",
  });

  const [lastKnowledgeSyncAt, setLastKnowledgeSyncAt] = useState<number>(Date.now());
  useEffect(() => {
    if (workspaceData) {
      setLastKnowledgeSyncAt(Date.now());
    }
  }, [workspaceData]);

  const rawHosts: any[] = useMemo(
    () => (workspaceData?.hosts?.edges || []).map((e: any) => e?.node).filter(Boolean),
    [workspaceData]
  );

  const serverRecords = useMemo(() => {
    const shellTabById = new Map<string, WorkspaceTab>();
    const pivotTabById = new Map<string, WorkspaceTab>();
    const openServerShells: LandingServerShell[] = [];
    const openServerPivots: LandingServerPivot[] = [];
    const allTasks: ShellTaskItem[] = [];

    for (const host of rawHosts) {
      const hostId = String(host.id);
      const hostName = host.name || host.primaryIP || `Host #${hostId}`;
      const hostIp = host.primaryIP || host.externalIP || undefined;
      const platform = host.platform;
      const beacons = (host.beacons?.edges || []).map((be: any) => be?.node).filter(Boolean);

      for (const beacon of beacons) {
        const beaconId = String(beacon.id);
        const beaconOffline = !isBeaconOnline(beacon);
        const privileged = isPrivilegedPrincipal(beacon.principal);
        const shells = (beacon.shells?.edges || []).map((se: any) => se?.node).filter(Boolean);

        for (const shell of shells) {
          const sId = String(shell.id);
          const syntheticShellNode = {
            ...shell,
            beacon: {
              ...beacon,
              host,
            },
          };
          const builtShellTab = buildShellTabFromGraphShell(syntheticShellNode);
          if (builtShellTab) {
            shellTabById.set(sId, builtShellTab);
          }

          if (!shell.closedAt) {
            openServerShells.push({
              id: sId,
              hostId,
              hostName,
              hostIp,
              platform,
              beaconName: beacon.name,
              principal: beacon.principal,
              privileged,
              transport: beacon.transport,
              createdAt: shell.createdAt,
              offline: beaconOffline,
            });
          }

          const pivots = (shell.pivots?.edges || []).map((pe: any) => pe?.node).filter(Boolean);
          for (const pivot of pivots) {
            const pId = String(pivot.id);
            const builtPivotTab = buildPivotTabFromGraphPivot(pivot, {
              shellId: sId,
              hostId,
              hostName,
              hostIp,
              platform,
              beaconId,
              beaconName: beacon.name,
              principal: beacon.principal,
              privileged,
            });
            pivotTabById.set(pId, builtPivotTab);

            if (!pivot.closedAt && hasPivotActivity(pivot)) {
              openServerPivots.push({
                id: pId,
                shellId: sId,
                hostId,
                hostName,
                platform,
                beaconName: beacon.name,
                kind: pivot.kind || "ssh",
                destination: pivot.destination,
                createdAt: pivot.createdAt,
              });
            }
          }

          const tasks = (shell.shellTasks?.edges || []).map((te: any) => te?.node).filter(Boolean);
          for (const task of tasks) {
            allTasks.push({
              id: String(task.id),
              createdAt: task.createdAt || shell.createdAt || "",
              input: task.input,
              output: task.output,
              error: task.error,
              shellId: sId,
            });
          }
        }
      }
    }

    openServerShells.sort((a, b) => Number(b.id) - Number(a.id));
    openServerPivots.sort((a, b) => Number(b.id) - Number(a.id));

    return {
      shellTabById,
      pivotTabById,
      openServerShells,
      openServerPivots,
      allTasks,
    };
  }, [rawHosts]);

  const currentHostNode = useMemo(() => {
    const shellHost = activeShellData?.node?.beacon?.host;
    const resolvedId = shellHost?.id || activeHostId;
    const rawMatch = resolvedId
      ? rawHosts.find((h) => String(h.id) === String(resolvedId)) || null
      : null;
    if (rawMatch && shellHost) {
      return {
        ...shellHost,
        ...rawMatch,
        beacons: rawMatch.beacons || shellHost.beacons,
        credentials: rawMatch.credentials || shellHost.credentials,
        files: rawMatch.files || shellHost.files,
        tags: rawMatch.tags || shellHost.tags,
      };
    }
    return rawMatch || shellHost || null;
  }, [activeHostId, activeShellData, rawHosts]);

  const currentHostTags: string[] = useMemo(() => {
    const edges = currentHostNode?.tags?.edges || [];
    return edges.map((e: any) => e?.node?.name).filter(Boolean);
  }, [currentHostNode]);

  const unifiedGraph = useMemo(
    () =>
      buildUnifiedGraphData({
        currentHostNode,
        hostId: currentHostNode?.id ? String(currentHostNode.id) : activeHostId,
        currentShellId: activeShellId,
        currentHostTags,
        currentShellPivots: activeShellPivots,
        knowledgeData: workspaceData,
      }),
    [currentHostNode, activeHostId, activeShellId, currentHostTags, activeShellPivots, workspaceData]
  );

  const networkHosts: KnowledgeHostItem[] = unifiedGraph.networkHosts;
  const allCredentials: KnowledgeCredentialItem[] = unifiedGraph.allCredentials;
  const hostCredentials: KnowledgeCredentialItem[] = unifiedGraph.hostCredentials;
  const hostFiles = unifiedGraph.hostFiles;
  const pivots: ShellPivotItem[] = unifiedGraph.nearbyPivots;
  const currentHostBeacons = unifiedGraph.currentHostBeacons;

  const allShellTasks: ShellTaskItem[] = useMemo(() => {
    const byId = new Map<string, ShellTaskItem>();
    for (const t of serverRecords.allTasks) {
      byId.set(String(t.id), t);
    }
    for (const t of activeShellTasks) {
      if (t?.id) {
        byId.set(String(t.id), t);
      }
    }
    return Array.from(byId.values());
  }, [serverRecords.allTasks, activeShellTasks]);

  const hostShells: KnowledgeShellItem[] = useMemo(() => {
    if (allShellTasks.length === 0) {
      return unifiedGraph.hostShells;
    }
    const tasksByShell = new Map<string, ShellTaskItem[]>();
    for (const t of allShellTasks) {
      if (!t.shellId) continue;
      const sid = String(t.shellId);
      const existing = tasksByShell.get(sid) || [];
      existing.push(t);
      tasksByShell.set(sid, existing);
    }
    return unifiedGraph.hostShells.map((shell) => {
      const extra = tasksByShell.get(String(shell.id));
      if (!extra || extra.length === 0) return shell;
      const byTaskId = new Map<string, { id?: string; input?: string | null; output?: string | null; error?: string | null }>();
      for (const t of shell.tasks || []) {
        const key = t.id ? String(t.id) : `${t.input || ""}::${t.output || ""}`;
        byTaskId.set(key, t);
      }
      for (const t of extra) {
        const key = t.id ? String(t.id) : `${t.input || ""}::${t.output || ""}`;
        if (!byTaskId.has(key)) {
          byTaskId.set(key, {
            id: t.id ? String(t.id) : undefined,
            input: t.input,
            output: t.output,
            error: t.error,
          });
        }
      }
      return {
        ...shell,
        tasks: Array.from(byTaskId.values()),
      };
    });
  }, [unifiedGraph.hostShells, allShellTasks]);

  const launcherOptions: LauncherBeaconOption[] = useMemo(
    () => buildLauncherOptions(networkHosts, hostShells, pivots),
    [networkHosts, hostShells, pivots]
  );

  const tomes: ShellTomeItem[] = useMemo(() => {
    const edges = tomesData?.tomes?.edges || [];
    return edges.map((e: any) => e?.node).filter(Boolean);
  }, [tomesData]);

  return {
    workspaceData,
    workspaceLoading,
    workspaceError,
    refetchWorkspace,
    tomes,
    refetchTomes,
    networkHosts,
    allCredentials,
    hostCredentials,
    hostFiles,
    pivots,
    hostShells,
    allShellTasks,
    currentHostBeacons,
    launcherOptions,
    openServerShells: serverRecords.openServerShells,
    openServerPivots: serverRecords.openServerPivots,
    shellTabById: serverRecords.shellTabById,
    pivotTabById: serverRecords.pivotTabById,
    lastKnowledgeSyncAt,
  };
}
