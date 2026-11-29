import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLazyQuery, useMutation } from "@apollo/client";
import { useToast } from "@chakra-ui/react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { MainSideNavLayout, PageWrapperContext } from "../../components/page-wrapper";
import HostsTreeDrawer from "../../components/hosts-tree/HostsTreeDrawer";
import { isPrivilegedPrincipal } from "../../components/hosts-tree/hostsTreeUtils";
import { AuthorizationContext } from "../../context/AuthorizationContext";
import { formatPivotTabLabel, isMatchingPivotTarget } from "./utils/networkGraphUtils";
import {
  CLOSE_PIVOT_MUTATION,
  CLOSE_PORTAL_MUTATION,
  CLOSE_SHELL_MUTATION,
  CREATE_SHELL_MUTATION,
  GET_SHELL,
} from "./graphql";
import { DEFAULT_RC_ALIASES_SCRIPT, registerUserSymbolsFromCode } from "./utils/eldritchLsp";
import {
  buildLauncherOptions,
  buildLauncherPivotHosts,
  buildPivotPrefillForHost,
  buildPivotTabFromGraphPivot,
  buildShellTabFromGraphShell,
  createPivotTabId,
  createShellTabId,
  formatTransportShort,
  getWorkspaceTabUri,
  isMissingNodeError,
  LauncherBeaconOption,
  NetworkHostDraft,
  WorkspaceTab,
} from "./utils/workspaceClusterUtils";
import {
  KnowledgeBeaconItem,
  KnowledgeHostItem,
  KnowledgeShellItem,
  ShellPivotItem,
} from "./hooks/useShellData";
import { useShellWorkspace } from "./hooks/useShellWorkspace";
import { useTabHotkeys } from "./hooks/useTabHotkeys";
import { useWorkspaceData } from "./hooks/useWorkspaceData";
import HostModal from "./components/graph/HostModal";
import MultiLineComposer, {
  loadRcEnabled,
  loadRcScript,
  loadShellFontSize,
} from "./components/MultiLineComposer";
import PtyTerminal from "./components/PtyTerminal";
import SessionSettings from "./components/SessionSettings";
import ShellEmptyLanding from "./components/ShellEmptyLanding";
import ShellHeader from "./components/ShellHeader";
import ShellHistoryDrawer from "./components/ShellHistoryDrawer";
import ShellScratchpad from "./components/ShellScratchpad";
import ShellStatusBar, { StatusBarTabContext } from "./components/ShellStatusBar";
import ShellTerminalInstance, {
  ShellTelemetryBridge,
  ShellTelemetrySnapshot,
} from "./components/ShellTerminalInstance";
import ShellWalkthrough from "./components/ShellWalkthrough";
import SshTerminal from "./components/SshTerminal";
import TabContextMenu from "./components/TabContextMenu";

export { formatPivotTabLabel };

const NUX_STORAGE_KEY = "tavern_shell_nux_dismissed_v1";

function formatTabDisplayTitle(tab: WorkspaceTab): string {
  if (tab.customTitle) return tab.customTitle;
  if (tab.kind === "shell") return tab.beaconName || `Shell #${tab.shellId}`;
  return formatPivotTabLabel({
    type: tab.kind === "pty" ? "pty" : "ssh",
    target: tab.target || (tab.kind === "pty" ? "PTY" : "SSH"),
    customTitle: tab.customTitle,
  });
}

const ShellContent = () => {
  const { shellId: routeShellId } = useParams<{ shellId?: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const authContext = useContext(AuthorizationContext);
  const currentUserData = authContext?.data;
  const currentUserId = currentUserData?.me?.id ? String(currentUserData.me.id) : undefined;
  const currentOperatorName = currentUserData?.me?.name;

  const {
    tabs,
    activeTabId,
    activeTab,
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
  } = useShellWorkspace();

  const [telemetryByShellId, setTelemetryByShellId] = useState<
    Record<string, ShellTelemetrySnapshot>
  >({});
  const [tabStatuses, setTabStatuses] = useState<
    Record<string, "connecting" | "connected" | "disconnected">
  >({});
  const [closingTabIds, setClosingTabIds] = useState<string[]>([]);
  const [closingPivotIds, setClosingPivotIds] = useState<string[]>([]);
  const [pendingPortalUpgradeShells, setPendingPortalUpgradeShells] = useState<
    Record<string, WorkspaceTab>
  >({});
  const pendingTabSeqRef = useRef(0);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [hostsOpen, setHostsOpen] = useState(false);
  const [activeBottomPanel, setActiveBottomPanel] = useState<
    "composer" | "settings" | "scratchpad" | null
  >(null);
  const composerOpen = activeBottomPanel === "composer";
  const sessionSettingsOpen = activeBottomPanel === "settings";
  const scratchpadOpen = activeBottomPanel === "scratchpad";
  const [composerCode, setComposerCode] = useState<string>("");
  const [rcCode, setRcCode] = useState<string>(() => loadRcScript());
  const [rcEnabled, setRcEnabled] = useState<boolean>(() => loadRcEnabled());
  const [shellFontSize, setShellFontSize] = useState<number>(() => loadShellFontSize());
  const [actionsMenuTourOpen, setActionsMenuTourOpen] = useState(false);
  const [queueTourOpen, setQueueTourOpen] = useState(false);
  const [sshModalOpenExternal, setSshModalOpenExternal] = useState(false);
  const [sshModalInitialTarget, setSshModalInitialTarget] = useState("");
  const [sshModalInitialCredentialId, setSshModalInitialCredentialId] = useState<
    string | undefined
  >(undefined);
  const [sshModalInitialHostId, setSshModalInitialHostId] = useState<string | undefined>(
    undefined
  );
  const [hostModalOpen, setHostModalOpen] = useState(false);
  const [hostModalDraft, setHostModalDraft] = useState<NetworkHostDraft | null>(null);
  const [optimisticNetworkHosts, setOptimisticNetworkHosts] = useState<KnowledgeHostItem[]>([]);
  const [showNuxBanner, setShowNuxBanner] = useState<boolean>(() => {
    try {
      return localStorage.getItem(NUX_STORAGE_KEY) !== "true";
    } catch {
      return true;
    }
  });

  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabTitle, setEditingTabTitle] = useState<string>("");
  const editInputRef = useRef<HTMLInputElement>(null);

  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean;
    x: number;
    y: number;
    tab: WorkspaceTab | null;
  }>({ isOpen: false, x: 0, y: 0, tab: null });

  const [fetchShellById] = useLazyQuery(GET_SHELL, { fetchPolicy: "network-only" });
  const [closePortalMutation] = useMutation(CLOSE_PORTAL_MUTATION);
  const [closePivotMutation] = useMutation(CLOSE_PIVOT_MUTATION);
  const [closeShellMutation] = useMutation(CLOSE_SHELL_MUTATION);
  const [createShellMutation, { loading: isSpawningShell }] = useMutation(CREATE_SHELL_MUTATION);

  const activeShellId = activeTab?.shellId || "";
  const activeTelemetry = activeShellId ? telemetryByShellId[activeShellId] : undefined;

  const {
    refetchWorkspace,
    tomes: workspaceTomes,
    refetchTomes,
    networkHosts: workspaceNetworkHosts,
    allCredentials: workspaceAllCredentials,
    hostShells: workspaceHostShells,
    allShellTasks: workspaceAllShellTasks,
    currentHostBeacons: workspaceCurrentHostBeacons,
    pivots: workspacePivots,
    launcherOptions,
    shellTabById,
    pivotTabById,
  } = useWorkspaceData({
    activeHostId: activeTab?.hostId,
    activeShellId: activeShellId || undefined,
    activeShellData: activeTelemetry?.shellData,
    activeShellPivots: activeTelemetry?.pivots,
    activeShellTasks: activeTelemetry?.shellTasks,
  });

  const routePivotId = searchParams.get("pivotId") || undefined;
  const incomingRouteKey = routeShellId ? `${routeShellId}:${routePivotId || ""}` : "";
  const lastSyncedRouteKeyRef = useRef<string | null>(null);

  // Merge inbound route (/shells/:shellId or ?pivotId=...) into the existing workspace without clearing tabs
  useLayoutEffect(() => {
    if (!incomingRouteKey) {
      lastSyncedRouteKeyRef.current = "";
      return;
    }
    if (incomingRouteKey === lastSyncedRouteKeyRef.current) {
      return;
    }
    lastSyncedRouteKeyRef.current = incomingRouteKey;

    if (routePivotId) {
      const resolvedPivot = pivotTabById.get(routePivotId);
      if (resolvedPivot) {
        upsertTab(resolvedPivot, { focus: true, revealInBar: true });
        return;
      }
      const fallbackShellId = routeShellId || "";
      upsertTab(
        {
          id: createPivotTabId(routePivotId),
          kind: "pivot",
          hostId: `shell-host-${fallbackShellId}`,
          hostName: `Host #${fallbackShellId}`,
          beaconName: `Pivot #${routePivotId}`,
          shellId: fallbackShellId,
          pivotId: routePivotId,
          target: `Pivot #${routePivotId}`,
        },
        { focus: true, revealInBar: true, preserveExisting: true }
      );
      return;
    }

    if (routeShellId) {
      const resolvedShell = shellTabById.get(routeShellId);
      if (resolvedShell) {
        upsertTab(resolvedShell, { focus: true, revealInBar: true });
        return;
      }
      upsertTab(
        {
          id: createShellTabId(routeShellId),
          kind: "shell",
          hostId: `shell-host-${routeShellId}`,
          hostName: `Shell #${routeShellId}`,
          beaconName: `Shell #${routeShellId}`,
          shellId: routeShellId,
        },
        { focus: true, revealInBar: true, preserveExisting: true }
      );
    }
  }, [incomingRouteKey, pivotTabById, routePivotId, routeShellId, shellTabById, upsertTab]);

  // Hydrate newly merged tabs when workspace cache resolves or via direct GET_SHELL lookup
  useEffect(() => {
    for (const tab of tabs) {
      if (tab.kind === "shell") {
        const resolved = shellTabById.get(tab.shellId);
        if (resolved) {
          updateTabMetadata(tab.id, {
            hostId: resolved.hostId,
            hostName: resolved.hostName,
            hostIp: resolved.hostIp,
            platform: resolved.platform,
            beaconId: resolved.beaconId,
            beaconName: resolved.beaconName,
            principal: resolved.principal,
            privileged: resolved.privileged,
            transport: resolved.transport,
            portalActive: resolved.portalActive,
            closedAt: resolved.closedAt,
            offline: resolved.offline,
          });
        }
      } else if (tab.pivotId) {
        const resolved = pivotTabById.get(tab.pivotId);
        if (resolved) {
          updateTabMetadata(tab.id, {
            hostId: resolved.hostId,
            hostName: resolved.hostName,
            hostIp: resolved.hostIp,
            platform: resolved.platform,
            beaconId: resolved.beaconId,
            beaconName: resolved.beaconName,
            principal: resolved.principal,
            privileged: resolved.privileged,
            transport: resolved.transport,
            target: resolved.target,
            portalActive: resolved.portalActive,
            closedAt: resolved.closedAt,
            offline: resolved.offline,
          });
        }
      }
    }
  }, [pivotTabById, shellTabById, tabs, updateTabMetadata]);

  const handleShellNotFound = useCallback(
    (missingShellId: string) => {
      const sId = String(missingShellId);
      removeTabsByShellId(sId);
      setTelemetryByShellId((prev) => {
        if (!(sId in prev)) return prev;
        const next = { ...prev };
        delete next[sId];
        return next;
      });
      setPendingPortalUpgradeShells((prev) => {
        if (!(sId in prev)) return prev;
        const next = { ...prev };
        delete next[sId];
        return next;
      });
    },
    [removeTabsByShellId]
  );

  // If a pivot/pty link resolved directly via GET_SHELL before GET_WORKSPACE_HOSTS arrived
  useEffect(() => {
    if (!routeShellId) return;
    if (shellTabById.has(routeShellId)) return;
    let cancelled = false;
    fetchShellById({ variables: { id: routeShellId } })
      .then((res) => {
        if (cancelled) return;
        const rawErrors = (res as { errors?: readonly unknown[] }).errors;
        if (rawErrors?.some((e) => isMissingNodeError(e)) || isMissingNodeError(res.error)) {
          handleShellNotFound(routeShellId);
          return;
        }
        const node = res.data?.node;
        if (!node?.id) {
          if (res.data && res.data.node === null) {
            handleShellNotFound(routeShellId);
          }
          return;
        }
        const shellTab = buildShellTabFromGraphShell(node);
        if (shellTab) {
          updateTabMetadata(createShellTabId(routeShellId), shellTab);
        }
        if (routePivotId) {
          const pivotsList = Array.isArray(node.pivots) ? node.pivots : [];
          const foundPivot = pivotsList.find((p: any) => String(p?.id) === String(routePivotId));
          if (foundPivot && shellTab) {
            const pivotTab = buildPivotTabFromGraphPivot(foundPivot, {
              shellId: shellTab.shellId,
              hostId: shellTab.hostId,
              hostName: shellTab.hostName,
              hostIp: shellTab.hostIp,
              platform: shellTab.platform,
              beaconId: shellTab.beaconId,
              beaconName: shellTab.beaconName,
              principal: shellTab.principal,
              privileged: shellTab.privileged,
            });
            updateTabMetadata(createPivotTabId(routePivotId), pivotTab);
          }
        }
      })
      .catch((err) => {
        if (!cancelled && isMissingNodeError(err)) {
          handleShellNotFound(routeShellId);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fetchShellById, handleShellNotFound, routePivotId, routeShellId, shellTabById, updateTabMetadata]);

  // When loading /shells with open workspace tabs, focus last active tab and keep URI synced with activeTab
  useEffect(() => {
    // Wait until any inbound deep-link merge runs first
    if (incomingRouteKey && incomingRouteKey !== lastSyncedRouteKeyRef.current) {
      return;
    }

    if (!routeShellId && tabs.length > 0) {
      const target = activeTab || tabs[tabs.length - 1];
      if (target && target.id !== activeTabId) {
        focusTab(target.id, { revealInBar: true });
      }
      const targetUri = getWorkspaceTabUri(target);
      const nextKey = target ? `${target.shellId}:${target.pivotId || ""}` : "";
      lastSyncedRouteKeyRef.current = nextKey;
      if (`${location.pathname}${location.search}` !== targetUri) {
        navigate(targetUri, { replace: true });
      }
      return;
    }

    const expectedUri = getWorkspaceTabUri(activeTab);
    const currentUri = `${location.pathname}${location.search}`;
    if (currentUri !== expectedUri) {
      const nextKey = activeTab ? `${activeTab.shellId}:${activeTab.pivotId || ""}` : "";
      lastSyncedRouteKeyRef.current = nextKey;
      navigate(expectedUri, { replace: true });
    }
  }, [
    activeTab,
    activeTabId,
    focusTab,
    incomingRouteKey,
    location.pathname,
    location.search,
    navigate,
    routeShellId,
    tabs,
  ]);

  useEffect(() => {
    const codeToRegister = rcCode && rcCode.trim() ? rcCode : DEFAULT_RC_ALIASES_SCRIPT;
    registerUserSymbolsFromCode(codeToRegister);
  }, [rcCode]);

  useEffect(() => {
    if (editingTabId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingTabId]);

  const handleDismissNuxBanner = useCallback(() => {
    setShowNuxBanner(false);
    try {
      localStorage.setItem(NUX_STORAGE_KEY, "true");
    } catch {
      // Ignore storage error
    }
  }, []);

  const handleTelemetryUpdate = useCallback(
    (sId: string, snapshot: ShellTelemetrySnapshot) => {
      setTelemetryByShellId((prev) =>
        prev[sId] === snapshot ? prev : { ...prev, [sId]: snapshot }
      );
    },
    []
  );

  const handleTabConnectionStatusChange = useCallback(
    (tabId: string, status: "connecting" | "connected" | "disconnected") => {
      setTabStatuses((prev) => ({ ...prev, [tabId]: status }));
      if (status === "disconnected") {
        updateTabMetadata(tabId, { offline: true, portalActive: false });
      }
    },
    [updateTabMetadata]
  );

  const handleOpenPortalTab = useCallback(
    (
      targetShellId: string,
      type: string,
      target: string,
      pivotId?: string,
      focusNewTab = true,
      credentialId?: string,
      shellDataOverride?: any,
      opts?: { allowMultiple?: boolean; portalId?: number | null }
    ) => {
      const normalizedKind: "pty" | "pivot" =
        type.toLowerCase() === "pty" ? "pty" : "pivot";
      const cleanedTarget =
        normalizedKind === "pty"
          ? "PTY"
          : target && target.toUpperCase() !== "PTY"
          ? target
          : "SSH";

      const shellNode =
        shellDataOverride?.node || telemetryByShellId[targetShellId]?.shellData?.node;
      const existingShellTab =
        shellTabById.get(targetShellId) ||
        tabs.find((t) => t.kind === "shell" && t.shellId === targetShellId);

      const beacon = shellNode?.beacon;
      const host = beacon?.host;
      const hostId = host?.id
        ? String(host.id)
        : existingShellTab?.hostId || `shell-host-${targetShellId}`;
      const hostName =
        host?.name || host?.primaryIP || existingShellTab?.hostName || `Host #${hostId}`;
      const principal = beacon?.principal || existingShellTab?.principal;

      if (pivotId) {
        const resolved = pivotTabById.get(String(pivotId));
        if (resolved) {
          upsertTab(
            {
              ...resolved,
              credentialId: credentialId ?? resolved.credentialId,
            },
            { focus: focusNewTab, revealInBar: true }
          );
          return;
        }

        // Bind to matching unbound pending tab of same shell + kind/target if one exists
        const pendingTab = tabs.find(
          (t) =>
            !t.pivotId &&
            t.shellId === targetShellId &&
            t.kind === normalizedKind &&
            (normalizedKind === "pty" || t.target === cleanedTarget)
        );
        if (pendingTab) {
          bindPivotIdToTab(pendingTab.id, String(pivotId), { target: cleanedTarget });
          if (focusNewTab) {
            focusTab(pendingTab.id, { revealInBar: true });
          }
          return;
        }
      } else if (!opts?.allowMultiple) {
        // Avoid duplicating identical unbound/bound pivot tab when user re-clicks
        const existingTab = tabs.find(
          (t) =>
            t.shellId === targetShellId &&
            t.kind === normalizedKind &&
            (normalizedKind === "pty" ? !t.closedAt : t.target === cleanedTarget && !t.closedAt)
        );
        if (existingTab) {
          if (focusNewTab) {
            focusTab(existingTab.id, { revealInBar: true });
          }
          return;
        }
      }

      const resolvedPortalId =
        opts?.portalId ??
        telemetryByShellId[targetShellId]?.portalId ??
        existingShellTab?.portalId;
      const seq = ++pendingTabSeqRef.current;
      const id = pivotId
        ? createPivotTabId(pivotId)
        : `${normalizedKind}-${targetShellId}-${Date.now()}-${seq}`;

      upsertTab(
        {
          id,
          kind: normalizedKind,
          hostId,
          hostName,
          hostIp: host?.primaryIP || host?.externalIP || existingShellTab?.hostIp,
          platform: host?.platform || existingShellTab?.platform,
          beaconId: beacon?.id ? String(beacon.id) : existingShellTab?.beaconId,
          beaconName: beacon?.name || existingShellTab?.beaconName || `Shell #${targetShellId}`,
          principal,
          privileged:
            existingShellTab?.privileged || isPrivilegedPrincipal(principal),
          transport: normalizedKind === "pty" ? "PTY" : "SSH",
          shellId: targetShellId,
          pivotId: pivotId ? String(pivotId) : undefined,
          portalId: resolvedPortalId,
          target: cleanedTarget,
          credentialId,
          portalActive: Boolean(resolvedPortalId),
        },
        { focus: focusNewTab, revealInBar: true }
      );
    },
    [
      bindPivotIdToTab,
      focusTab,
      pivotTabById,
      shellTabById,
      tabs,
      telemetryByShellId,
      upsertTab,
    ]
  );

  const handleCreateShellOnHost = useCallback(
    async ({
      hostId,
      hostName,
      hostIp,
      platform,
      beaconId,
      beaconName,
      principal,
      transport,
    }: {
      hostId?: string;
      hostName?: string;
      hostIp?: string;
      platform?: string;
      beaconId?: string;
      beaconName?: string;
      principal?: string;
      transport?: string;
    }) => {
      if (!beaconId) {
        toast({
          title: "Cannot create shell",
          description: `No active beacon is available on ${hostName || "this host"}.`,
          status: "warning",
          duration: 4000,
          isClosable: true,
        });
        return;
      }
      try {
        const response = await createShellMutation({ variables: { beaconId } });
        const newShellId = response.data?.createShell?.id;
        if (newShellId) {
          const sId = String(newShellId);
          upsertTab(
            {
              id: createShellTabId(sId),
              kind: "shell",
              hostId: hostId || `shell-host-${sId}`,
              hostName: hostName || hostIp || `Host #${hostId || sId}`,
              hostIp,
              platform,
              beaconId: String(beaconId),
              beaconName: beaconName || `Shell #${sId}`,
              principal,
              privileged: isPrivilegedPrincipal(principal),
              transport: formatTransportShort(transport),
              shellId: sId,
            },
            { focus: true, revealInBar: true }
          );
          toast({
            title: "New shell created",
            description: `Opened Shell #${sId}${hostName ? ` on ${hostName}` : ""}.`,
            status: "success",
            duration: 3000,
            isClosable: true,
          });
          refetchWorkspace().catch(() => {});
        }
      } catch (err: any) {
        toast({
          title: "Failed to create shell",
          description: err?.message || "An error occurred while creating a shell.",
          status: "error",
          duration: 5000,
          isClosable: true,
        });
      }
    },
    [createShellMutation, refetchWorkspace, toast, upsertTab]
  );

  const handlePortalUpgradeComplete = useCallback((upgradedShellId: string) => {
    const sId = String(upgradedShellId);
    setPendingPortalUpgradeShells((prev) => {
      if (!(sId in prev)) return prev;
      const next = { ...prev };
      delete next[sId];
      return next;
    });
  }, []);

  const handleSelectLauncherBeacon = useCallback(
    async (option: LauncherBeaconOption) => {
      await handleCreateShellOnHost({
        hostId: option.hostId,
        hostName: option.hostName,
        hostIp: option.hostIp,
        platform: option.platform,
        beaconId: option.beaconId,
        beaconName: option.beaconName,
        principal: option.principal,
        transport: option.transport,
      });
    },
    [handleCreateShellOnHost]
  );

  const handleSelectLauncherPty = useCallback(
    async (option: LauncherBeaconOption) => {
      if (!option.beaconId) {
        toast({
          title: "Cannot open PTY",
          description: `No active beacon is available on ${option.hostName || "this host"}.`,
          status: "warning",
          duration: 4000,
          isClosable: true,
        });
        return;
      }

      const openTabsForBeacon = tabs.filter(
        (t) => t.kind === "shell" && t.beaconId === option.beaconId && !t.closedAt
      );
      const tabWithPortal = openTabsForBeacon.find((t) =>
        Boolean(
          telemetryByShellId[t.shellId]?.portalId ??
            t.portalId ??
            shellTabById.get(t.shellId)?.portalId
        )
      );

      let targetShellId =
        tabWithPortal?.shellId ||
        (option.existingPortalId ? option.existingShellId : undefined) ||
        openTabsForBeacon[0]?.shellId ||
        option.existingShellId;

      let resolvedPortalId: number | undefined =
        (targetShellId
          ? telemetryByShellId[targetShellId]?.portalId ??
            tabs.find((t) => t.kind === "shell" && t.shellId === targetShellId)?.portalId ??
            shellTabById.get(targetShellId)?.portalId ??
            undefined
          : undefined) ?? option.existingPortalId;

      if (!targetShellId) {
        try {
          const response = await createShellMutation({
            variables: { beaconId: option.beaconId },
          });
          const newShellId = response.data?.createShell?.id;
          if (!newShellId) {
            return;
          }
          targetShellId = String(newShellId);
          refetchWorkspace().catch(() => {});
        } catch (err: any) {
          toast({
            title: "Failed to open PTY",
            description:
              err?.message || "An error occurred while creating a shell for PTY.",
            status: "error",
            duration: 5000,
            isClosable: true,
          });
          return;
        }
      }

      const syntheticShellData = {
        node: {
          id: targetShellId,
          beacon: {
            id: option.beaconId,
            name: option.beaconName,
            principal: option.principal,
            transport: option.transport,
            host: {
              id: option.hostId,
              name: option.hostName,
              primaryIP: option.hostIp,
              platform: option.platform,
            },
          },
        },
      };

      handleOpenPortalTab(
        targetShellId,
        "pty",
        "PTY",
        undefined,
        true,
        undefined,
        syntheticShellData,
        { allowMultiple: true, portalId: resolvedPortalId ?? null }
      );

      if (!resolvedPortalId) {
        const stubTab: WorkspaceTab = {
          id: createShellTabId(targetShellId),
          kind: "shell",
          hostId: option.hostId,
          hostName: option.hostName,
          hostIp: option.hostIp,
          platform: option.platform,
          beaconId: option.beaconId,
          beaconName: option.beaconName,
          principal: option.principal,
          privileged: option.privileged,
          transport: option.transport,
          shellId: targetShellId,
        };
        setPendingPortalUpgradeShells((prev) => ({
          ...prev,
          [targetShellId!]: stubTab,
        }));
      }
    },
    [
      createShellMutation,
      handleOpenPortalTab,
      refetchWorkspace,
      shellTabById,
      tabs,
      telemetryByShellId,
      toast,
    ]
  );

  const handleSelectLauncherPivotHost = useCallback(
    (host: KnowledgeHostItem) => {
      const credsPool =
        workspaceAllCredentials.length > 0
          ? workspaceAllCredentials
          : activeTelemetry?.allCredentials || [];
      const prefill = buildPivotPrefillForHost(host, credsPool);
      setSshModalInitialTarget(prefill.target);
      setSshModalInitialCredentialId(prefill.credentialId);
      setSshModalInitialHostId(prefill.hostId);
      setSshModalOpenExternal(true);
    },
    [activeTelemetry?.allCredentials, workspaceAllCredentials]
  );

  const handleCreateNetworkHostFromLauncher = useCallback((draft: NetworkHostDraft) => {
    setHostModalDraft(draft);
    setHostModalOpen(true);
  }, []);

  const handleHostSaved = useCallback(
    (savedHost?: KnowledgeHostItem) => {
      if (savedHost) {
        setOptimisticNetworkHosts((prev) => {
          const existingIdx = prev.findIndex(
            (h) =>
              (savedHost.networkHostId && h.networkHostId === savedHost.networkHostId) ||
              h.id === savedHost.id
          );
          if (existingIdx >= 0) {
            const next = [...prev];
            next[existingIdx] = savedHost;
            return next;
          }
          return [savedHost, ...prev];
        });
      }
      refetchWorkspace().catch(() => {});
    },
    [refetchWorkspace]
  );

  const handleSpawnFreshShell = useCallback(
    (target?: { hostId?: string; hostName?: string; beaconId?: string }) => {
      const sNode = activeTelemetry?.shellData?.node;
      const beaconId = target?.beaconId || sNode?.beacon?.id || activeTab?.beaconId;
      const hostId = target?.hostId || sNode?.beacon?.host?.id || activeTab?.hostId;
      const hostName =
        target?.hostName || sNode?.beacon?.host?.name || activeTab?.hostName;
      handleCreateShellOnHost({
        hostId: hostId ? String(hostId) : undefined,
        hostName,
        beaconId: beaconId ? String(beaconId) : undefined,
        beaconName: sNode?.beacon?.name || activeTab?.beaconName,
        platform: sNode?.beacon?.host?.platform || activeTab?.platform,
        principal: sNode?.beacon?.principal || activeTab?.principal,
        transport: sNode?.beacon?.transport || activeTab?.transport,
      });
    },
    [activeTab, activeTelemetry, handleCreateShellOnHost]
  );

  const handleCloseWorkspaceTab = useCallback(
    async (tab: WorkspaceTab) => {
      setClosingTabIds((prev) => (prev.includes(tab.id) ? prev : [...prev, tab.id]));

      if (tab.kind === "shell") {
        try {
          await closeShellMutation({ variables: { shellID: tab.shellId } });
          removeTab(tab.id);
          setTelemetryByShellId((prev) => {
            const hasPivotSibling = tabs.some(
              (t) => t.id !== tab.id && t.shellId === tab.shellId
            );
            if (hasPivotSibling || !(tab.shellId in prev)) return prev;
            const next = { ...prev };
            delete next[tab.shellId];
            return next;
          });
          toast({
            title: "Shell closed",
            description: `Closed Shell #${tab.shellId}. Open pivots remain active.`,
            status: "success",
            duration: 3000,
            isClosable: true,
          });
          refetchWorkspace().catch(() => {});
        } catch (err: any) {
          toast({
            title: "Failed to close shell",
            description: err?.message || "An error occurred while closing the shell.",
            status: "error",
            duration: 5000,
            isClosable: true,
          });
        } finally {
          setClosingTabIds((prev) => prev.filter((id) => id !== tab.id));
        }
        return;
      }

      // PTY or SSH pivot tab: close pivot explicitly if bound to server pivotId, then remove
      const rawPivotId = tab.pivotId != null ? String(tab.pivotId).trim() : "";
      const pidStr = rawPivotId && !/^(pivot|pty)-/.test(rawPivotId) ? rawPivotId : "";
      if (pidStr) {
        setClosingPivotIds((prev) => (prev.includes(pidStr) ? prev : [...prev, pidStr]));
      }
      try {
        if (pidStr) {
          await closePivotMutation({ variables: { pivotID: pidStr } });
        }
        removeTab(tab.id);
        toast({
          title: tab.kind === "pty" ? "PTY closed" : "Pivot closed",
          description:
            tab.kind === "pty"
              ? "The PTY session has been terminated."
              : `Closed pivot ${tab.target || (pidStr ? `#${pidStr}` : "session")}.`,
          status: "success",
          duration: 3000,
          isClosable: true,
        });
        refetchWorkspace().catch(() => {});
      } catch (err: any) {
        toast({
          title: "Failed to close session",
          description: err?.message || "An error occurred while closing the session.",
          status: "error",
          duration: 5000,
          isClosable: true,
        });
      } finally {
        setClosingTabIds((prev) => prev.filter((id) => id !== tab.id));
        if (pidStr) {
          setClosingPivotIds((prev) => prev.filter((id) => id !== pidStr));
        }
      }
    },
    [closePivotMutation, closeShellMutation, refetchWorkspace, removeTab, tabs, toast]
  );

  const handleClosePivotFromDrawer = useCallback(
    async (pivot: { id: string; kind?: string; destination?: string }) => {
      const pidStr = String(pivot.id || "").trim();
      if (!pidStr) return;

      const matchingTab = tabs.find(
        (t) =>
          t.id === pidStr ||
          (t.pivotId != null && String(t.pivotId) === pidStr) ||
          t.id === createPivotTabId(pidStr)
      );
      if (matchingTab) {
        await handleCloseWorkspaceTab(matchingTab);
        return;
      }

      // Synthetic tab IDs (e.g. "pivot-<shellId>-<ts>-<seq>" or "pty-...") are client-local
      // placeholders before/without server pivot binding and must never hit closePivot GraphQL.
      if (/^(pivot|pty)-/.test(pidStr)) {
        removeTab(pidStr);
        return;
      }

      setClosingPivotIds((prev) => (prev.includes(pidStr) ? prev : [...prev, pidStr]));
      try {
        await closePivotMutation({ variables: { pivotID: pidStr } });
        toast({
          title: String(pivot.kind || "").toLowerCase() === "pty" ? "PTY closed" : "Pivot closed",
          description: `Closed ${pivot.destination || `Pivot #${pidStr}`}.`,
          status: "success",
          duration: 3000,
          isClosable: true,
        });
        refetchWorkspace().catch(() => {});
      } catch (err: any) {
        toast({
          title: "Failed to close session",
          description: err?.message || "An error occurred while closing the pivot.",
          status: "error",
          duration: 5000,
          isClosable: true,
        });
      } finally {
        setClosingPivotIds((prev) => prev.filter((id) => id !== pidStr));
      }
    },
    [closePivotMutation, handleCloseWorkspaceTab, refetchWorkspace, removeTab, tabs, toast]
  );

  const handleClosePortal = useCallback(async () => {
    const portalId = activeTelemetry?.portalId;
    if (!portalId) return;
    try {
      await closePortalMutation({ variables: { id: portalId } });
      activeTelemetry?.handles.setPortalId(null);
      toast({
        title: "Portal closed",
        description: "The active portal has been closed.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
      refetchWorkspace().catch(() => {});
    } catch (err: any) {
      toast({
        title: "Failed to close portal",
        description: err?.message || "An error occurred while closing the portal.",
        status: "error",
        duration: 5000,
        isClosable: true,
      });
    }
  }, [activeTelemetry, closePortalMutation, refetchWorkspace, toast]);

  const ensureShellTabFocused = useCallback(
    (sId: string) => {
      const existing = tabs.find((t) => t.kind === "shell" && t.shellId === sId);
      if (existing) {
        focusTab(existing.id, { revealInBar: true });
        return;
      }
      const resolved = shellTabById.get(sId);
      if (resolved) {
        upsertTab(resolved, { focus: true, revealInBar: true });
      }
    },
    [focusTab, shellTabById, tabs, upsertTab]
  );

  const handleExport = useCallback(() => {
    const inputs = activeTelemetry?.handles.getSessionInputs() || "";
    if (inputs) {
      navigator.clipboard.writeText(inputs);
      toast({
        title: "Copied to clipboard",
        description: "Session input history has been copied to your clipboard.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } else {
      toast({
        title: "No inputs to export",
        description: "There are no completed commands in the current session.",
        status: "info",
        duration: 3000,
        isClosable: true,
      });
    }
  }, [activeTelemetry, toast]);

  const handleNewPortal = useCallback(() => {
    if (!activeShellId || !activeTelemetry) return;
    ensureShellTabFocused(activeShellId);
    activeTelemetry.handles.executeCode("portal.create()");
    setTimeout(() => activeTelemetry.handles.focusTerminal(), 0);
  }, [activeShellId, activeTelemetry, ensureShellTabFocused]);

  const handleSshConnect = useCallback(
    (target: string, credentialId?: string) => {
      const fallbackOption =
        launcherOptions.find((o) => o.existingShellId && o.existingPortalId) ||
        launcherOptions.find((o) => o.existingShellId);
      const targetShellId = activeShellId || fallbackOption?.existingShellId || "";
      if (!targetShellId) {
        toast({
          title: "No active shell",
          description: "Open or select a shell session before opening an SSH pivot.",
          status: "warning",
          duration: 3000,
          isClosable: true,
        });
        return;
      }
      const existingPortal =
        telemetryByShellId[targetShellId]?.portalId ??
        shellTabById.get(targetShellId)?.portalId ??
        (shellTabById.get(targetShellId)?.portalActive ? 1 : undefined) ??
        fallbackOption?.existingPortalId;
      handleOpenPortalTab(
        targetShellId,
        "ssh",
        target,
        undefined,
        true,
        credentialId,
        undefined,
        { portalId: existingPortal }
      );
      if (!existingPortal) {
        const stub =
          shellTabById.get(targetShellId) ||
          tabs.find((t) => t.kind === "shell" && t.shellId === targetShellId);
        if (stub) {
          setPendingPortalUpgradeShells((prev) => ({
            ...prev,
            [targetShellId]: stub,
          }));
        }
      }
    },
    [
      activeShellId,
      handleOpenPortalTab,
      launcherOptions,
      shellTabById,
      tabs,
      telemetryByShellId,
      toast,
    ]
  );

  const handlePtyOpen = useCallback(() => {
    if (!activeShellId) {
      toast({
        title: "No active shell",
        description: "Open or select a shell session before opening a PTY session.",
        status: "warning",
        duration: 3000,
        isClosable: true,
      });
      return;
    }
    handleOpenPortalTab(activeShellId, "pty", "PTY", undefined, true);
  }, [activeShellId, handleOpenPortalTab, toast]);

  const handleRunCode = useCallback(
    (code: string) => {
      if (!activeShellId || !activeTelemetry) return;
      ensureShellTabFocused(activeShellId);
      activeTelemetry.handles.executeCode(code);
    },
    [activeShellId, activeTelemetry, ensureShellTabFocused]
  );

  const handleLoadIntoComposer = useCallback(
    (code: string) => {
      if (activeShellId) {
        ensureShellTabFocused(activeShellId);
      }
      setComposerCode(code);
      setActiveBottomPanel("composer");
    },
    [activeShellId, ensureShellTabFocused]
  );

  const handleReconnect = useCallback(() => {
    activeTelemetry?.handles.reconnect();
  }, [activeTelemetry]);

  const handleFocusClusterByIndex = useCallback(
    (idx: number) => {
      const targetCluster = clusters[idx];
      if (!targetCluster) return;
      focusTab(targetCluster.displayedTab.id, { revealInBar: true });
    },
    [clusters, focusTab]
  );

  useTabHotkeys(clusters.length, handleFocusClusterByIndex);

  const openShellIds = useMemo(
    () => new Set(tabs.filter((t) => t.kind === "shell").map((t) => t.shellId)),
    [tabs]
  );

  const openShellTabs = useMemo(
    () => tabs.filter((t) => t.kind === "shell"),
    [tabs]
  );

  const openPivotTabs = useMemo(
    () => tabs.filter((t) => t.kind !== "shell"),
    [tabs]
  );

  const needsTelemetryBridge = Boolean(
    activeTab &&
      activeTab.kind !== "shell" &&
      !openShellTabs.some((t) => t.shellId === activeTab.shellId)
  );

  const mergedCredentials =
    workspaceAllCredentials.length > 0
      ? workspaceAllCredentials
      : activeTelemetry?.allCredentials || [];
  const mergedNetworkHosts = useMemo(() => {
    const combined: typeof workspaceNetworkHosts = [];
    const seenIds = new Set<string>();
    const seenNetworkHostIds = new Set<string>();
    const seenHostIds = new Set<string>();
    const seenByIp = new Map<string, { hostId: string; networkHostId: string }>();

    const appendHost = (h: (typeof workspaceNetworkHosts)[number]) => {
      const rawId = String(h.id);
      const nhId = h.networkHostId ? String(h.networkHostId) : "";
      const hId = h.hostId ? String(h.hostId) : "";
      const ip = (h.ipAddress || "").trim().toLowerCase();

      if (seenIds.has(rawId)) return;
      if (nhId && seenNetworkHostIds.has(nhId)) return;
      if (hId && seenHostIds.has(hId)) return;

      const existingAtIp = ip ? seenByIp.get(ip) : undefined;
      if (existingAtIp) {
        const conflictingHostId = Boolean(hId && existingAtIp.hostId && hId !== existingAtIp.hostId);
        const conflictingNhId = Boolean(
          nhId && existingAtIp.networkHostId && nhId !== existingAtIp.networkHostId
        );
        if (!conflictingHostId && !conflictingNhId) {
          return;
        }
      }

      seenIds.add(rawId);
      if (nhId) seenNetworkHostIds.add(nhId);
      if (hId) seenHostIds.add(hId);
      if (ip && !seenByIp.has(ip)) {
        seenByIp.set(ip, { hostId: hId, networkHostId: nhId });
      }
      combined.push(h);
    };

    for (const h of workspaceNetworkHosts) appendHost(h);
    for (const h of activeTelemetry?.networkHosts || []) appendHost(h);
    for (const h of optimisticNetworkHosts) appendHost(h);

    return combined;
  }, [activeTelemetry?.networkHosts, optimisticNetworkHosts, workspaceNetworkHosts]);
  const activePortalId = activeTelemetry?.portalId ?? activeTab?.portalId ?? null;
  const activeShellData = activeTelemetry?.shellData;
  const activeShellClosedAt = activeShellData?.node?.closedAt || activeTab?.closedAt || null;
  const activeQueuedTasks = activeTelemetry?.queuedTasks || [];
  const activeRunningTasks = activeTelemetry?.runningTasks || [];
  const rawTabStatus =
    activeTab && activeTab.kind !== "shell"
      ? tabStatuses[activeTab.id] || (activeTab.closedAt ? "disconnected" : "connecting")
      : activeTelemetry?.connectionStatus || "connected";
  const activeStatus =
    rawTabStatus === "connecting" ? "reconnecting" : rawTabStatus;
  const activeIsConnecting =
    activeTab && activeTab.kind !== "shell"
      ? rawTabStatus === "connecting" && !activeTab.closedAt
      : Boolean(activeTelemetry?.isConnecting);

  const effectiveHostId =
    activeShellData?.node?.beacon?.host?.id || activeTab?.hostId;
  const effectiveHostName =
    activeShellData?.node?.beacon?.host?.name || activeTab?.hostName;
  const effectiveHostIp =
    activeShellData?.node?.beacon?.host?.primaryIP || activeTab?.hostIp;

  const mergedHostShells: KnowledgeShellItem[] = useMemo(() => {
    const byId = new Map<string, KnowledgeShellItem>();
    const addShell = (s: KnowledgeShellItem) => {
      const id = String(s.id);
      if (!byId.has(id)) {
        byId.set(id, s);
      }
    };

    for (const s of workspaceHostShells) {
      addShell(s);
    }
    for (const snapshot of Object.values(telemetryByShellId)) {
      for (const s of snapshot.hostShells || []) {
        addShell(s);
      }
      const node = snapshot.shellData?.node;
      if (node?.id && !byId.has(String(node.id))) {
        const sId = String(node.id);
        const hId = node.beacon?.host?.id ? String(node.beacon.host.id) : undefined;
        addShell({
          id: sId,
          createdAt: node.createdAt || "",
          closedAt: node.closedAt,
          beaconId: node.beacon?.id ? String(node.beacon.id) : "",
          beaconName: node.beacon?.name || `Shell #${sId}`,
          beaconPrincipal: node.beacon?.principal,
          beaconInterval: node.beacon?.interval,
          beaconOnline: true,
          isLive: !node.closedAt,
          portalId: snapshot.portalId,
          ownerId: node.owner?.id ? String(node.owner.id) : undefined,
          ownerName: node.owner?.name,
          hostId: hId,
          hostName: node.beacon?.host?.name || node.beacon?.host?.primaryIP,
          isCurrentHost: Boolean(effectiveHostId && hId && String(effectiveHostId) === hId),
        });
      }
    }
    for (const tab of openShellTabs) {
      if (tab.closedAt) continue;
      const sId = String(tab.shellId);
      if (byId.has(sId)) continue;
      const resolvedHostId =
        tab.hostId && !tab.hostId.startsWith("shell-host-") ? String(tab.hostId) : effectiveHostId;
      addShell({
        id: sId,
        createdAt: tab.createdAt || "",
        closedAt: tab.closedAt,
        beaconId: tab.beaconId || "",
        beaconName: tab.beaconName || `Shell #${sId}`,
        beaconPrincipal: tab.principal,
        beaconOnline: !tab.offline,
        isLive: true,
        portalId: telemetryByShellId[sId]?.portalId ?? tab.portalId,
        hostId: resolvedHostId,
        hostName: tab.hostName,
        isCurrentHost: Boolean(
          effectiveHostId && resolvedHostId && String(resolvedHostId) === String(effectiveHostId)
        ),
      });
    }

    return Array.from(byId.values());
  }, [effectiveHostId, openShellTabs, telemetryByShellId, workspaceHostShells]);

  const mergedAllShellTasks =
    workspaceAllShellTasks.length > 0
      ? workspaceAllShellTasks
      : activeTelemetry?.allShellTasks || [];

  const mergedPivots: ShellPivotItem[] = useMemo(() => {
    const byId = new Map<string, ShellPivotItem>();
    const addPivot = (p: ShellPivotItem, fallbackShellId?: string) => {
      if (!p?.id) return;
      const pId = String(p.id);
      const nextShellId = p.shellId ? String(p.shellId) : fallbackShellId;
      const existing = byId.get(pId);
      if (!existing) {
        byId.set(pId, nextShellId ? { ...p, id: pId, shellId: nextShellId } : { ...p, id: pId });
      } else if (!existing.shellId && nextShellId) {
        byId.set(pId, { ...existing, shellId: nextShellId });
      }
    };

    for (const p of workspacePivots) {
      addPivot(p);
    }
    for (const [sId, snapshot] of Object.entries(telemetryByShellId)) {
      for (const p of snapshot.pivots || []) {
        addPivot(p, sId);
      }
    }

    const currentItems = Array.from(byId.values());
    for (const tab of openPivotTabs) {
      if (tab.closedAt) continue;
      const pId = tab.pivotId ? String(tab.pivotId) : "";
      if (pId) {
        if (!byId.has(pId)) {
          const isPty = tab.kind === "pty";
          const resolvedHostId =
            tab.hostId && !tab.hostId.startsWith("shell-host-") ? String(tab.hostId) : effectiveHostId;
          addPivot({
            id: pId,
            createdAt: tab.createdAt,
            kind: isPty ? "PTY" : "SSH",
            destination: isPty ? "pty" : tab.target || "SSH",
            customTitle: tab.customTitle,
            closedAt: null,
            shellId: tab.shellId,
            hostId: resolvedHostId,
            hostName: tab.hostName,
            isCurrentHost: Boolean(
              effectiveHostId && resolvedHostId && String(resolvedHostId) === String(effectiveHostId)
            ),
          });
        }
        continue;
      }

      const isPty = tab.kind === "pty";
      const alreadyTracked = currentItems.some((p) => {
        if (p.closedAt) return false;
        if (String(p.shellId || "") !== String(tab.shellId)) return false;
        const pIsPty = String(p.kind || "").toLowerCase() === "pty";
        if (isPty) return pIsPty;
        return !pIsPty && isMatchingPivotTarget("ssh", tab.target, p.destination);
      });
      if (alreadyTracked) continue;

      const resolvedHostId =
        tab.hostId && !tab.hostId.startsWith("shell-host-") ? String(tab.hostId) : effectiveHostId;
      addPivot({
        id: tab.id,
        createdAt: tab.createdAt,
        kind: isPty ? "PTY" : "SSH",
        destination: isPty ? "pty" : tab.target || "SSH",
        customTitle: tab.customTitle,
        closedAt: null,
        shellId: tab.shellId,
        hostId: resolvedHostId,
        hostName: tab.hostName,
        isCurrentHost: Boolean(
          effectiveHostId && resolvedHostId && String(resolvedHostId) === String(effectiveHostId)
        ),
      });
    }

    return Array.from(byId.values());
  }, [effectiveHostId, openPivotTabs, telemetryByShellId, workspacePivots]);

  const mergedTomes =
    workspaceTomes.length > 0 ? workspaceTomes : activeTelemetry?.tomes || [];

  const mergedLauncherOptions = useMemo(
    () => buildLauncherOptions(mergedNetworkHosts, mergedHostShells, mergedPivots),
    [mergedNetworkHosts, mergedHostShells, mergedPivots]
  );

  const mergedPivotModalHosts = useMemo(
    () => buildLauncherPivotHosts(mergedNetworkHosts, mergedHostShells, mergedPivots),
    [mergedNetworkHosts, mergedHostShells, mergedPivots]
  );

  const mergedHostBeacons: KnowledgeBeaconItem[] = useMemo(() => {
    const byId = new Map<string, KnowledgeBeaconItem>();
    for (const b of workspaceCurrentHostBeacons) {
      byId.set(String(b.id), b);
    }
    for (const b of activeTelemetry?.currentHostBeacons || []) {
      const id = String(b.id);
      if (!byId.has(id)) {
        byId.set(id, b);
      }
    }
    return Array.from(byId.values());
  }, [activeTelemetry?.currentHostBeacons, workspaceCurrentHostBeacons]);

  const statusBarTabContext: StatusBarTabContext | null = useMemo(() => {
    if (!activeTab) return null;
    const shellNodeHostId =
      activeShellData?.node &&
      String(activeShellData.node.id || "") === String(activeTab.shellId)
        ? activeShellData.node.beacon?.host?.id
        : undefined;
    const candidateHostId =
      (shellNodeHostId ? String(shellNodeHostId) : undefined) ||
      (activeTab.hostId && !String(activeTab.hostId).startsWith("shell-host-")
        ? String(activeTab.hostId)
        : undefined) ||
      (activeTab.shellId
        ? shellTabById.get(String(activeTab.shellId))?.hostId
        : undefined) ||
      mergedHostShells.find((s) => String(s.id) === String(activeTab.shellId))?.hostId;
    const resolvedHostId =
      candidateHostId && !String(candidateHostId).startsWith("shell-host-")
        ? String(candidateHostId)
        : undefined;

    return {
      kind: activeTab.kind,
      hostId: resolvedHostId,
      hostName: activeTab.hostName,
      beaconName: activeTab.beaconName,
      principal: activeTab.principal,
      target: activeTab.target,
      transport: activeTab.transport,
    };
  }, [activeShellData, activeTab, mergedHostShells, shellTabById]);

  return (
    <div className="shell-font-onest flex flex-col flex-1 min-h-0 h-full w-full overflow-hidden bg-[#11131a] text-[#d4d4d4]">
      <ShellWalkthrough
        isOpen={
          showNuxBanner &&
          Boolean(activeTab) &&
          !activeIsConnecting &&
          !activeShellClosedAt
        }
        onDismiss={handleDismissNuxBanner}
        onOpenComposer={() => setActiveBottomPanel("composer")}
        onCloseComposer={() =>
          setActiveBottomPanel((prev) => (prev === "composer" ? null : prev))
        }
        onOpenScratchpad={() => setActiveBottomPanel("scratchpad")}
        onCloseScratchpad={() =>
          setActiveBottomPanel((prev) => (prev === "scratchpad" ? null : prev))
        }
        onOpenSessionSettings={() => setActiveBottomPanel("settings")}
        onCloseSessionSettings={() =>
          setActiveBottomPanel((prev) => (prev === "settings" ? null : prev))
        }
        onOpenAccessDrawer={() => {
          setHostsOpen(true);
          setHistoryOpen(false);
        }}
        onCloseAccessDrawer={() => setHostsOpen(false)}
        onPortalStepChange={setActionsMenuTourOpen}
        onQueueStepChange={setQueueTourOpen}
      />

      <ShellHeader
        shellData={activeShellData}
        activeUsers={activeTelemetry?.activeUsers}
        portalId={activePortalId}
        clusterBarProps={{
          clusters,
          activeTabId,
          revealTabIdRef,
          launcherOptions: mergedLauncherOptions,
          pivotHosts: mergedNetworkHosts,
          hostShells: mergedHostShells,
          pivots: mergedPivots,
          openShellIds,
          closingTabIds,
          editingTabId,
          editingTabTitle,
          editInputRef,
          onChangeEditingTitle: setEditingTabTitle,
          onCommitRename: (tabId, title) => {
            renameTab(tabId, title.trim() || undefined);
            setEditingTabId(null);
          },
          onCancelRename: () => setEditingTabId(null),
          onStartRename: (tab) => {
            setEditingTabId(tab.id);
            setEditingTabTitle(formatTabDisplayTitle(tab));
          },
          onFocusTab: (tab) => focusTab(tab.id, { revealInBar: true }),
          onCloseTab: handleCloseWorkspaceTab,
          onReorderHosts: reorderHosts,
          onSelectLauncherBeacon: handleSelectLauncherBeacon,
          onSelectLauncherPty: handleSelectLauncherPty,
          onSelectLauncherPivotHost: handleSelectLauncherPivotHost,
          onCreateNetworkHost: handleCreateNetworkHostFromLauncher,
          onContextMenuTab: (e, tab) => {
            e.preventDefault();
            e.stopPropagation();
            setContextMenu({
              isOpen: true,
              x: e.clientX,
              y: e.clientY,
              tab,
            });
          },
        }}
        onExport={handleExport}
        onNewPortal={handleNewPortal}
        onClosePortal={handleClosePortal}
        onSshConnect={handleSshConnect}
        onPtyOpen={handlePtyOpen}
        onSendCtrlC={() => activeTelemetry?.handles.sendCtrlC()}
        onSendCtrlR={() => activeTelemetry?.handles.sendCtrlR()}
        historyOpen={historyOpen}
        onToggleHistory={() => {
          setHistoryOpen((prev) => !prev);
          setHostsOpen(false);
        }}
        historyCount={activeTelemetry?.shellTasks.length || 0}
        activeQueueCount={activeQueuedTasks.length + activeRunningTasks.length}
        hostsOpen={hostsOpen}
        onToggleHosts={() => {
          setHostsOpen((prev) => !prev);
          setHistoryOpen(false);
        }}
        credentials={mergedCredentials}
        hosts={mergedPivotModalHosts}
        onCredentialCreated={() => refetchWorkspace()}
        sshModalOpenExternal={sshModalOpenExternal}
        sshModalInitialTarget={sshModalInitialTarget}
        sshModalInitialCredentialId={sshModalInitialCredentialId}
        sshModalInitialHostId={sshModalInitialHostId}
        onCloseSshModalExternal={() => {
          setSshModalOpenExternal(false);
          setSshModalInitialTarget("");
          setSshModalInitialCredentialId(undefined);
          setSshModalInitialHostId(undefined);
        }}
        onLoadIntoComposer={handleLoadIntoComposer}
        composerOpen={composerOpen}
        onToggleComposer={() =>
          setActiveBottomPanel((prev) => (prev === "composer" ? null : "composer"))
        }
        onSpawnFreshShell={activeTab ? () => handleSpawnFreshShell() : undefined}
        onReplayTutorial={() => {
          setHistoryOpen(false);
          setHostsOpen(false);
          setShowNuxBanner(true);
        }}
        actionsMenuTourOpen={actionsMenuTourOpen}
      />

      {/* Main Workspace Row: Terminal/Landing + Optional Drawers */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {tabs.length === 0 && (
            <ShellEmptyLanding
              options={mergedLauncherOptions}
              pivotHosts={mergedNetworkHosts}
              hostShells={mergedHostShells}
              pivots={mergedPivots}
              openShellIds={openShellIds}
              onSelectBeacon={handleSelectLauncherBeacon}
              onSelectPty={handleSelectLauncherPty}
              onSelectPivotHost={handleSelectLauncherPivotHost}
              onCreateNetworkHost={handleCreateNetworkHostFromLauncher}
            />
          )}

          {openShellTabs.map((tab) => (
            <ShellTerminalInstance
              key={tab.id}
              tab={tab}
              shellId={tab.shellId}
              isActive={activeTabId === tab.id}
              fontSize={shellFontSize}
              rcCode={rcCode}
              rcEnabled={rcEnabled}
              historyOpen={historyOpen && activeShellId === tab.shellId}
              hostsOpen={hostsOpen && activeShellId === tab.shellId}
              isSpawningShell={isSpawningShell}
              autoUpgradePortal={Boolean(pendingPortalUpgradeShells[tab.shellId])}
              onPortalUpgradeComplete={handlePortalUpgradeComplete}
              onTelemetryUpdate={handleTelemetryUpdate}
              onOpenPortalTab={handleOpenPortalTab}
              onSyncTabMetadata={updateTabMetadata}
              onSpawnFreshShell={handleSpawnFreshShell}
              onCommandSubmitted={() => refetchWorkspace().catch(() => {})}
              onShellNotFound={handleShellNotFound}
            />
          ))}

          {Object.values(pendingPortalUpgradeShells)
            .filter((stubTab) => !openShellTabs.some((t) => t.shellId === stubTab.shellId))
            .map((stubTab) => (
              <ShellTerminalInstance
                key={`portal-upgrade-${stubTab.shellId}`}
                tab={stubTab}
                shellId={stubTab.shellId}
                isActive={false}
                fontSize={shellFontSize}
                rcCode={rcCode}
                rcEnabled={false}
                autoUpgradePortal={true}
                onPortalUpgradeComplete={handlePortalUpgradeComplete}
                onTelemetryUpdate={handleTelemetryUpdate}
                onOpenPortalTab={handleOpenPortalTab}
                onSyncTabMetadata={updateTabMetadata}
                onSpawnFreshShell={handleSpawnFreshShell}
                onCommandSubmitted={() => refetchWorkspace().catch(() => {})}
                onShellNotFound={handleShellNotFound}
              />
            ))}

          {needsTelemetryBridge &&
            activeTab &&
            !pendingPortalUpgradeShells[activeTab.shellId] && (
              <ShellTelemetryBridge
                shellId={activeTab.shellId}
                historyOpen={historyOpen}
                hostsOpen={hostsOpen}
                onTelemetryUpdate={handleTelemetryUpdate}
                onShellNotFound={handleShellNotFound}
              />
            )}

          {openPivotTabs.map((tab) => {
            const isTabActive = activeTabId === tab.id;
            const resolvedPortalId =
              telemetryByShellId[tab.shellId]?.portalId ??
              tab.portalId ??
              shellTabById.get(tab.shellId)?.portalId ??
              (shellTabById.get(tab.shellId)?.portalActive ? 1 : 0);
            const canMountStream = Boolean(resolvedPortalId || tab.pivotId);
            const layoutKey = `${activeTabId}:${historyOpen}:${hostsOpen}:${composerOpen}:${sessionSettingsOpen}:${scratchpadOpen}:${shellFontSize}`;

            return (
              <div
                key={tab.id}
                data-testid={`pivot-instance-${tab.id}`}
                className={
                  isTabActive ? "flex-1 flex flex-col min-h-0 overflow-hidden" : "hidden"
                }
              >
                {tab.kind === "pivot" && canMountStream && (
                  <SshTerminal
                    portalId={resolvedPortalId || 0}
                    target={tab.target || "SSH"}
                    credentialId={tab.credentialId}
                    pivotId={tab.pivotId ? parseInt(tab.pivotId, 10) : undefined}
                    shellId={tab.shellId}
                    isActive={isTabActive}
                    layoutKey={layoutKey}
                    fontSize={shellFontSize}
                    onConnectionStatusChange={(status) =>
                      handleTabConnectionStatusChange(tab.id, status)
                    }
                    onPivotCreated={(createdPivotId) =>
                      bindPivotIdToTab(tab.id, String(createdPivotId))
                    }
                    onCloseTab={() => handleCloseWorkspaceTab(tab)}
                  />
                )}
                {tab.kind === "pty" && canMountStream && (
                  <PtyTerminal
                    portalId={resolvedPortalId || 0}
                    pivotId={tab.pivotId ? parseInt(tab.pivotId, 10) : undefined}
                    shellId={tab.shellId}
                    isActive={isTabActive}
                    layoutKey={layoutKey}
                    fontSize={shellFontSize}
                    onConnectionStatusChange={(status) =>
                      handleTabConnectionStatusChange(tab.id, status)
                    }
                    onPivotCreated={(createdPivotId) =>
                      bindPivotIdToTab(tab.id, String(createdPivotId))
                    }
                    onCloseTab={() => handleCloseWorkspaceTab(tab)}
                  />
                )}
                {!canMountStream && (
                  <div className="flex-1 flex items-center justify-center text-xs text-gray-400">
                    {pendingPortalUpgradeShells[tab.shellId]
                      ? `Opening interactive portal on Shell #${tab.shellId} for PTY...`
                      : `Waiting for active portal stream on Shell #${tab.shellId}...`}
                  </div>
                )}
              </div>
            );
          })}

          {activeTab && (
            <>
              <MultiLineComposer
                isOpen={composerOpen}
                onToggle={() =>
                  setActiveBottomPanel((prev) =>
                    prev === "composer" ? null : "composer"
                  )
                }
                code={composerCode}
                onChange={setComposerCode}
                onRunCode={handleRunCode}
                disabled={Boolean(activeShellClosedAt)}
                tomes={mergedTomes}
                fontSize={shellFontSize}
                defaultAuthor={
                  currentOperatorName || activeShellData?.node?.owner?.name
                }
                onTomeCreated={(createdTome) => {
                  refetchTomes?.();
                  toast({
                    title: "Tome created",
                    description: `"${createdTome.name}" has been saved and is now available in your tomes.`,
                    status: "success",
                    duration: 4000,
                    isClosable: true,
                  });
                }}
              />
              <SessionSettings
                isOpen={sessionSettingsOpen}
                onToggle={() =>
                  setActiveBottomPanel((prev) =>
                    prev === "settings" ? null : "settings"
                  )
                }
                onClose={() =>
                  setActiveBottomPanel((prev) => (prev === "settings" ? null : prev))
                }
                disabled={Boolean(activeShellClosedAt)}
                tomes={mergedTomes}
                rcCode={rcCode}
                onRcCodeChange={setRcCode}
                rcEnabled={rcEnabled}
                onRcEnabledChange={setRcEnabled}
                fontSize={shellFontSize}
                onFontSizeChange={setShellFontSize}
              />
              <ShellScratchpad
                isOpen={scratchpadOpen}
                onToggle={() =>
                  setActiveBottomPanel((prev) =>
                    prev === "scratchpad" ? null : "scratchpad"
                  )
                }
                shellId={activeShellId}
                fontSize={shellFontSize}
              />
            </>
          )}
        </div>

        <HostsTreeDrawer
          isOpen={hostsOpen}
          onClose={() => setHostsOpen(false)}
          hosts={mergedNetworkHosts}
          shells={mergedHostShells}
          currentHostBeacons={mergedHostBeacons}
          shellTasks={mergedAllShellTasks}
          pivots={mergedPivots.map((p) => ({
            ...p,
            customTitle: tabs.find(
              (t) => String(t.pivotId) === String(p.id) || t.id === String(p.id)
            )?.customTitle,
          }))}
          currentHostId={effectiveHostId}
          currentHostName={effectiveHostName}
          currentHostIp={effectiveHostIp}
          currentShellId={activeShellId || undefined}
          currentPivotId={
            activeTab && activeTab.kind !== "shell"
              ? String(activeTab.pivotId || activeTab.id)
              : undefined
          }
          currentUserId={currentUserId}
          currentUserName={currentOperatorName}
          availableCredentials={mergedCredentials}
          portalOpen={Boolean(activePortalId)}
          onOpenPty={handlePtyOpen}
          onSelectShell={(targetShellId) => {
            const sId = String(targetShellId);
            const openExisting = tabs.find(
              (t) => t.kind === "shell" && String(t.shellId) === sId
            );
            if (openExisting) {
              focusTab(openExisting.id, { revealInBar: true });
              return;
            }
            const resolved = shellTabById.get(sId);
            if (resolved) {
              upsertTab(resolved, { focus: true, revealInBar: true });
            } else {
              navigate(`/shells/${targetShellId}`);
            }
          }}
          onCreateShellForHost={(target) => handleCreateShellOnHost(target)}
          onSelectPivot={(pivot, targetShellId) => {
            const openExisting = tabs.find(
              (t) => t.id === String(pivot.id) || String(t.pivotId) === String(pivot.id)
            );
            if (openExisting) {
              focusTab(openExisting.id, { revealInBar: true });
              return;
            }
            const resolved = pivotTabById.get(String(pivot.id));
            if (resolved) {
              upsertTab(resolved, { focus: true, revealInBar: true });
              return;
            }
            const sId = targetShellId ? String(targetShellId) : activeShellId;
            if (!sId) return;
            const isPty = String(pivot.kind || "").toLowerCase() === "pty";
            handleOpenPortalTab(
              sId,
              isPty ? "pty" : "ssh",
              isPty ? "PTY" : pivot.destination || "SSH",
              String(pivot.id),
              true
            );
          }}
          onOpenSshWithTarget={(target) => {
            setSshModalInitialTarget(target);
            setSshModalInitialCredentialId(undefined);
            setSshModalOpenExternal(true);
          }}
          onClosePivot={handleClosePivotFromDrawer}
          closingPivotIds={closingPivotIds}
          onHostSaved={handleHostSaved}
          onCredentialCreated={() => refetchWorkspace()}
        />

        <ShellHistoryDrawer
          isOpen={historyOpen}
          onClose={() => setHistoryOpen(false)}
          shellTasks={activeTelemetry?.shellTasks || []}
          allShellTasks={mergedAllShellTasks}
          currentShellId={activeShellId || undefined}
          onRunCode={handleRunCode}
          onLoadIntoComposer={handleLoadIntoComposer}
          onSelectShell={(targetShellId) => {
            const resolved = shellTabById.get(String(targetShellId));
            if (resolved) {
              upsertTab(resolved, { focus: true, revealInBar: true });
            } else {
              navigate(`/shells/${targetShellId}`);
            }
          }}
        />
      </div>

      {activeTab && (
        <ShellStatusBar
          portalId={activePortalId}
          timeUntilCallback={activeTelemetry?.timeUntilCallback || "--"}
          isMissedCallback={Boolean(activeTelemetry?.isMissedCallback)}
          callbackStats={activeTelemetry?.callbackStats}
          connectionStatus={activeStatus}
          connectionMessage={activeTelemetry?.connectionMessage}
          isConnecting={activeIsConnecting}
          closedAt={
            activeTab.kind === "shell" ? activeShellClosedAt : activeTab.closedAt
          }
          activeTabContext={statusBarTabContext}
          queuedCount={activeQueuedTasks.length}
          runningCount={activeRunningTasks.length}
          queuedTasks={activeQueuedTasks}
          runningTasks={activeRunningTasks}
          queueTourOpen={queueTourOpen}
          sessionSettingsOpen={sessionSettingsOpen}
          onToggleSessionSettings={() =>
            setActiveBottomPanel((prev) =>
              prev === "settings" ? null : "settings"
            )
          }
          composerOpen={composerOpen}
          onToggleComposer={() =>
            setActiveBottomPanel((prev) =>
              prev === "composer" ? null : "composer"
            )
          }
          scratchpadOpen={scratchpadOpen}
          onToggleScratchpad={() =>
            setActiveBottomPanel((prev) =>
              prev === "scratchpad" ? null : "scratchpad"
            )
          }
          onNewPortal={handleNewPortal}
          onClosePortal={handleClosePortal}
          onReconnect={handleReconnect}
        />
      )}

      <TabContextMenu
        isOpen={contextMenu.isOpen}
        x={contextMenu.x}
        y={contextMenu.y}
        tabLabel={contextMenu.tab ? formatTabDisplayTitle(contextMenu.tab) : ""}
        hasCustomName={Boolean(contextMenu.tab?.customTitle)}
        onClose={() => setContextMenu((prev) => ({ ...prev, isOpen: false }))}
        onRename={() => {
          if (contextMenu.tab) {
            setEditingTabId(contextMenu.tab.id);
            setEditingTabTitle(formatTabDisplayTitle(contextMenu.tab));
          }
        }}
        onResetName={() => {
          if (contextMenu.tab) {
            renameTab(contextMenu.tab.id, undefined);
          }
        }}
        onCloseTab={() => {
          if (contextMenu.tab) {
            handleCloseWorkspaceTab(contextMenu.tab);
          }
        }}
      />

      <HostModal
        isOpen={hostModalOpen}
        onClose={() => {
          setHostModalOpen(false);
          setHostModalDraft(null);
        }}
        initialDraft={hostModalDraft}
        availableCredentials={mergedCredentials}
        onHostSaved={handleHostSaved}
        onCredentialCreated={() => refetchWorkspace()}
      />
    </div>
  );
};

const Shell = () => {
  const isInPageWrapper = useContext(PageWrapperContext);
  if (isInPageWrapper) {
    return <ShellContent />;
  }
  return (
    <MainSideNavLayout>
      <ShellContent />
    </MainSideNavLayout>
  );
};

export default Shell;
