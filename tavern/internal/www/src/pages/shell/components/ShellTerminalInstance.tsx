import React, { useCallback, useEffect, useMemo, useRef } from "react";
import AlertError from "../../../components/tavern-base-ui/AlertError";
import { ConnectionStatus } from "../../../lib/browser-adapter";
import { isBeaconOnline } from "../utils/networkGraphUtils";
import {
  formatTransportShort,
  WorkspaceTab,
} from "../utils/workspaceClusterUtils";
import { isPrivilegedPrincipal } from "../../../components/hosts-tree/hostsTreeUtils";
import {
  CallbackStats,
  useCallbackTimer,
} from "../hooks/useCallbackTimer";
import {
  KnowledgeCredentialItem,
  KnowledgeHostItem,
  KnowledgeShellItem,
  ShellPivotItem,
  ShellTaskItem,
  ShellTomeItem,
  useShellData,
} from "../hooks/useShellData";
import { useShellTerminal } from "../hooks/useShellTerminal";
import InterpreterStatusBanner from "./InterpreterStatusBanner";
import {
  hasShellExecutedRc,
  markShellExecutedRc,
} from "./MultiLineComposer";
import ShellTerminal from "./ShellTerminal";

const EMPTY_HISTORY: string[] = [];

export interface ShellTerminalHandles {
  executeCode: (code: string) => boolean;
  setShellInput: (code: string) => void;
  getSessionInputs: () => string;
  sendCtrlC: () => void;
  sendCtrlR: () => void;
  clearTerminal: () => void;
  focusTerminal: () => void;
  reconnect: () => void;
  refetchShell: () => Promise<any>;
  refetchHistory: () => void;
  setPortalId: React.Dispatch<React.SetStateAction<number | null>>;
}

export interface ShellTelemetrySnapshot {
  shellId: string;
  loading: boolean;
  error: any;
  connectionError: string | null;
  shellData: any;
  beaconData: any;
  portalData: any;
  portalId: number | null;
  activeUsers: any[];
  shellTasks: ShellTaskItem[];
  allShellTasks: ShellTaskItem[];
  totalTaskCount: number;
  queuedTasks: ShellTaskItem[];
  runningTasks: ShellTaskItem[];
  stuckTask: ShellTaskItem | null;
  stuckElapsedSeconds: number;
  pivots: ShellPivotItem[];
  allCredentials: KnowledgeCredentialItem[];
  hostCredentials: KnowledgeCredentialItem[];
  networkHosts: KnowledgeHostItem[];
  hostFiles: any[];
  hostProcessCount: number;
  hostShells: KnowledgeShellItem[];
  currentHostBeacons: any[];
  tomes: ShellTomeItem[];
  localHistory: string[];
  connectionStatus: ConnectionStatus;
  connectionMessage?: string;
  isConnecting: boolean;
  isReplReady: boolean;
  isPromptBusy: boolean;
  timeUntilCallback: string;
  isMissedCallback: boolean;
  isLateCheckin: boolean;
  callbackStats: CallbackStats;
  lastKnowledgeSyncAt?: number;
  handles: ShellTerminalHandles;
}

export interface ShellTerminalInstanceProps {
  tab: WorkspaceTab;
  shellId: string;
  isActive: boolean;
  fontSize: number;
  rcCode: string;
  rcEnabled: boolean;
  historyOpen?: boolean;
  hostsOpen?: boolean;
  isSpawningShell?: boolean;
  autoUpgradePortal?: boolean;
  onPortalUpgradeComplete?: (shellId: string) => void;
  onTelemetryUpdate: (shellId: string, snapshot: ShellTelemetrySnapshot) => void;
  onOpenPortalTab: (
    shellId: string,
    type: string,
    target: string,
    pivotId?: string,
    focus?: boolean,
    credentialId?: string,
    shellData?: any
  ) => void;
  onSyncTabMetadata: (tabId: string, patch: Partial<WorkspaceTab>) => void;
  onSpawnFreshShell: (target?: {
    hostId?: string;
    hostName?: string;
    beaconId?: string;
  }) => void;
  onCommandSubmitted?: () => void;
  onShellNotFound?: (shellId: string) => void;
}

const ShellTerminalInstance: React.FC<ShellTerminalInstanceProps> = ({
  tab,
  shellId,
  isActive,
  fontSize,
  rcCode,
  rcEnabled,
  historyOpen = false,
  hostsOpen = false,
  isSpawningShell = false,
  autoUpgradePortal = false,
  onPortalUpgradeComplete,
  onTelemetryUpdate,
  onOpenPortalTab,
  onSyncTabMetadata,
  onSpawnFreshShell,
  onCommandSubmitted,
  onShellNotFound,
}) => {
  const {
    loading,
    error,
    isShellMissing,
    shellData,
    beaconData,
    portalData,
    portalId,
    setPortalId,
    activeUsers,
    shellTasks,
    allShellTasks,
    totalTaskCount,
    queuedTasks,
    runningTasks,
    stuckTask,
    stuckElapsedSeconds,
    pivots,
    tomes,
    refetchHistory,
    hostCredentials,
    allCredentials,
    networkHosts,
    hostFiles,
    hostProcessCount,
    hostShells,
    currentHostBeacons,
    lastKnowledgeSyncAt,
    refetchKnowledgeGraph,
    refetchShell,
  } = useShellData(shellId, { historyOpen, hostsOpen });

  const { timeUntilCallback, isMissedCallback, isLateCheckin, callbackStats } =
    useCallbackTimer(beaconData, shellData?.node?.beacon?.interval);

  const shellDataRef = useRef<any>(shellData);
  shellDataRef.current = shellData;

  const handleOpenPortalFromTerminal = useCallback(
    (type: string, target: string, pivotId?: string) => {
      onOpenPortalTab(
        shellId,
        type,
        target,
        pivotId,
        true,
        undefined,
        shellDataRef.current
      );
    },
    [onOpenPortalTab, shellId]
  );

  const handleTerminalCommandSubmitted = useCallback(() => {
    refetchHistory();
    refetchKnowledgeGraph();
    onCommandSubmitted?.();
  }, [onCommandSubmitted, refetchHistory, refetchKnowledgeGraph]);

  const {
    termRef,
    connectionError,
    completions,
    showCompletions,
    completionPos,
    completionIndex,
    promptPos,
    isAwaitingCommand,
    completedTaskIds,
    handleMouseMove,
    tooltipState,
    handleCompletionSelect,
    connectionStatus,
    connectionMessage,
    isReplReady,
    isInitialConnecting,
    handleTooltipMouseEnter,
    handleTooltipMouseLeave,
    getSessionInputs,
    setShellInput,
    executeCode,
    clearTerminal,
    localHistory,
    focusTerminal,
    sendCtrlC,
    sendCtrlR,
    reconnect,
  } = useShellTerminal(
    shellId,
    loading,
    error,
    shellData,
    setPortalId,
    isLateCheckin,
    handleOpenPortalFromTerminal,
    handleTerminalCommandSubmitted,
    allShellTasks.length > 0 ? allShellTasks : shellTasks,
    fontSize
  );

  // Sync live shell metadata back to workspace cluster chip state
  useEffect(() => {
    const shellNode = shellData?.node;
    if (!shellNode) return;
    const beacon = shellNode.beacon;
    const host = beacon?.host;
    const beaconForStatus = beaconData?.node || beacon;
    const beaconOffline = beaconForStatus ? !isBeaconOnline(beaconForStatus) : false;
    const principal = beacon?.principal || "";

    onSyncTabMetadata(tab.id, {
      hostId: host?.id ? String(host.id) : tab.hostId,
      hostName: host?.name || host?.primaryIP || tab.hostName,
      hostIp: host?.primaryIP || host?.externalIP || tab.hostIp,
      platform: host?.platform || tab.platform,
      beaconId: beacon?.id ? String(beacon.id) : tab.beaconId,
      beaconName: beacon?.name || tab.beaconName,
      principal,
      privileged: isPrivilegedPrincipal(principal),
      transport: formatTransportShort(beacon?.transport || tab.transport),
      portalId,
      portalActive: Boolean(portalId),
      closedAt: shellNode.closedAt || null,
      offline: Boolean(shellNode.closedAt) || beaconOffline,
    });
  }, [
    beaconData?.node,
    onSyncTabMetadata,
    portalId,
    shellData?.node,
    tab.beaconId,
    tab.beaconName,
    tab.hostId,
    tab.hostIp,
    tab.hostName,
    tab.id,
    tab.platform,
    tab.transport,
  ]);

  // Auto-run shared RC script once per shell when REPL becomes ready
  useEffect(() => {
    if (
      !shellId ||
      !rcEnabled ||
      !rcCode.trim() ||
      !isReplReady ||
      connectionStatus !== "connected" ||
      shellData?.node?.closedAt ||
      hasShellExecutedRc(shellId)
    ) {
      return;
    }
    if (executeCode(rcCode)) {
      markShellExecutedRc(shellId);
    }
  }, [
    connectionStatus,
    executeCode,
    isReplReady,
    rcCode,
    rcEnabled,
    shellData?.node?.closedAt,
    shellId,
  ]);

  // Automatically upgrade shell to a portal when requested by a pending PTY/SSH action
  const autoUpgradeAttemptedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!autoUpgradePortal || !shellId) {
      autoUpgradeAttemptedRef.current = null;
      return;
    }
    if (portalId) {
      onPortalUpgradeComplete?.(shellId);
      return;
    }
    if (
      !isReplReady ||
      connectionStatus !== "connected" ||
      shellData?.node?.closedAt ||
      autoUpgradeAttemptedRef.current === shellId
    ) {
      return;
    }
    if (executeCode("portal.create()")) {
      autoUpgradeAttemptedRef.current = shellId;
    }
  }, [
    autoUpgradePortal,
    connectionStatus,
    executeCode,
    isReplReady,
    onPortalUpgradeComplete,
    portalId,
    shellData?.node?.closedAt,
    shellId,
  ]);

  // Refit & focus terminal when switched back to active tab
  const wasActiveRef = useRef(false);
  useEffect(() => {
    if (isActive && !wasActiveRef.current) {
      if (typeof window !== "undefined") {
        window.requestAnimationFrame(() => {
          window.dispatchEvent(new Event("resize"));
          focusTerminal();
        });
      } else {
        focusTerminal();
      }
    }
    wasActiveRef.current = isActive;
  }, [focusTerminal, isActive]);

  const completedTaskIdSet = useMemo(
    () => new Set(completedTaskIds),
    [completedTaskIds]
  );
  const activeQueuedTasks = useMemo(
    () => queuedTasks.filter((t) => !completedTaskIdSet.has(String(t.id))),
    [completedTaskIdSet, queuedTasks]
  );
  const activeRunningTasks = useMemo(
    () => runningTasks.filter((t) => !completedTaskIdSet.has(String(t.id))),
    [completedTaskIdSet, runningTasks]
  );
  const isPromptBusy =
    activeQueuedTasks.length > 0 ||
    activeRunningTasks.length > 0 ||
    isAwaitingCommand;
  const isConnecting =
    (loading || isInitialConnecting) && !shellData?.node?.closedAt;

  const reconnectFull = useCallback(() => {
    if (!shellDataRef.current?.node?.id) {
      refetchShell().catch(() => {});
    }
    reconnect();
  }, [reconnect, refetchShell]);

  const handlesRef = useRef<ShellTerminalHandles | null>(null);
  handlesRef.current = {
    executeCode,
    setShellInput,
    getSessionInputs,
    sendCtrlC,
    sendCtrlR,
    clearTerminal,
    focusTerminal,
    reconnect: reconnectFull,
    refetchShell,
    refetchHistory,
    setPortalId,
  };

  const stableHandles: ShellTerminalHandles = useMemo(
    () => ({
      executeCode: (code) => handlesRef.current?.executeCode(code) ?? false,
      setShellInput: (code) => handlesRef.current?.setShellInput(code),
      getSessionInputs: () => handlesRef.current?.getSessionInputs() ?? "",
      sendCtrlC: () => handlesRef.current?.sendCtrlC(),
      sendCtrlR: () => handlesRef.current?.sendCtrlR(),
      clearTerminal: () => handlesRef.current?.clearTerminal(),
      focusTerminal: () => handlesRef.current?.focusTerminal(),
      reconnect: () => handlesRef.current?.reconnect(),
      refetchShell: () => handlesRef.current?.refetchShell() ?? Promise.resolve(),
      refetchHistory: () => handlesRef.current?.refetchHistory(),
      setPortalId: (v) => handlesRef.current?.setPortalId(v),
    }),
    []
  );

  const telemetrySig = [
    shellId,
    loading,
    Boolean(error),
    connectionError || "",
    shellData?.node?.id || "",
    shellData?.node?.closedAt || "",
    beaconData?.node?.lastSeenAt || "",
    beaconData?.node?.nextSeenAt || "",
    portalData?.node?.closedAt || "",
    portalId ?? "",
    activeUsers.length,
    shellTasks.length,
    allShellTasks.length,
    totalTaskCount,
    activeQueuedTasks.length,
    activeRunningTasks.length,
    stuckTask?.id || "",
    stuckElapsedSeconds,
    pivots.length,
    hostShells.length,
    allCredentials.length,
    networkHosts.length,
    tomes.length,
    localHistory.length,
    connectionStatus,
    connectionMessage || "",
    isConnecting,
    isReplReady,
    isPromptBusy,
    timeUntilCallback,
    isMissedCallback,
    isLateCheckin,
    callbackStats?.missedCount ?? "",
    callbackStats?.onTimePercentage ?? "",
    lastKnowledgeSyncAt ?? "",
  ].join("|");

  const lastEmittedSigRef = useRef<string>("");
  useEffect(() => {
    if (lastEmittedSigRef.current === telemetrySig) {
      return;
    }
    lastEmittedSigRef.current = telemetrySig;
    onTelemetryUpdate(shellId, {
      shellId,
      loading,
      error,
      connectionError,
      shellData,
      beaconData,
      portalData,
      portalId,
      activeUsers,
      shellTasks,
      allShellTasks,
      totalTaskCount,
      queuedTasks: activeQueuedTasks,
      runningTasks: activeRunningTasks,
      stuckTask,
      stuckElapsedSeconds,
      pivots,
      allCredentials,
      hostCredentials,
      networkHosts,
      hostFiles,
      hostProcessCount,
      hostShells,
      currentHostBeacons,
      tomes,
      localHistory,
      connectionStatus,
      connectionMessage,
      isConnecting,
      isReplReady,
      isPromptBusy,
      timeUntilCallback,
      isMissedCallback,
      isLateCheckin,
      callbackStats,
      lastKnowledgeSyncAt,
      handles: stableHandles,
    });
  });

  const notifiedMissingRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isShellMissing) {
      notifiedMissingRef.current = null;
      return;
    }
    if (notifiedMissingRef.current === shellId) return;
    notifiedMissingRef.current = shellId;
    onShellNotFound?.(shellId);
  }, [isShellMissing, onShellNotFound, shellId]);

  const handleBannerSpawnFreshShell = useCallback(() => {
    const host = shellDataRef.current?.node?.beacon?.host;
    const beacon = shellDataRef.current?.node?.beacon;
    onSpawnFreshShell({
      hostId: host?.id ? String(host.id) : tab.hostId,
      hostName: host?.name || tab.hostName,
      beaconId: beacon?.id ? String(beacon.id) : tab.beaconId,
    });
  }, [onSpawnFreshShell, tab.beaconId, tab.hostId, tab.hostName]);

  if (isShellMissing) {
    return null;
  }

  if (connectionError) {
    return (
      <div
        data-testid={`shell-instance-${tab.id}`}
        className={isActive ? "flex-1 flex flex-col min-h-0 overflow-hidden p-5" : "hidden"}
      >
        <AlertError label="Shell Connection Failed" details={connectionError} />
      </div>
    );
  }

  return (
    <div
      data-testid={`shell-instance-${tab.id}`}
      className={isActive ? "flex-1 flex flex-col min-h-0 overflow-hidden" : "hidden"}
    >
      <InterpreterStatusBanner
        closedAt={shellData?.node?.closedAt}
        connectionStatus={connectionStatus}
        connectionMessage={connectionMessage}
        isConnecting={isConnecting}
        stuckTask={
          stuckTask && !completedTaskIdSet.has(String(stuckTask.id))
            ? { task: stuckTask, elapsedSeconds: stuckElapsedSeconds }
            : null
        }
        queuedTasks={activeQueuedTasks}
        runningTasks={activeRunningTasks}
        timeUntilCallback={timeUntilCallback}
        onSpawnFreshShell={handleBannerSpawnFreshShell}
        isSpawningShell={isSpawningShell}
        onReconnect={reconnectFull}
      />

      <ShellTerminal
        termRef={termRef}
        fontSize={fontSize}
        isConnecting={isConnecting}
        isPromptBusy={isPromptBusy}
        isMissedCallback={isMissedCallback}
        promptPos={promptPos}
        completions={completions}
        showCompletions={showCompletions}
        completionPos={completionPos}
        completionIndex={completionIndex}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleTooltipMouseLeave}
        tooltipState={tooltipState}
        handleCompletionSelect={handleCompletionSelect}
        onTooltipMouseEnter={handleTooltipMouseEnter}
        onTooltipMouseLeave={handleTooltipMouseLeave}
      />
    </div>
  );
};

/**
 * Lightweight telemetry bridge when the active tab is a PTY/SSH pivot whose
 * parent Shell tab is not open in the workspace.
 */
export const ShellTelemetryBridge: React.FC<{
  shellId: string;
  historyOpen?: boolean;
  hostsOpen?: boolean;
  onTelemetryUpdate: (shellId: string, snapshot: ShellTelemetrySnapshot) => void;
  onShellNotFound?: (shellId: string) => void;
}> = ({ shellId, historyOpen = false, hostsOpen = false, onTelemetryUpdate, onShellNotFound }) => {
  const {
    loading,
    error,
    isShellMissing,
    shellData,
    beaconData,
    portalData,
    portalId,
    setPortalId,
    activeUsers,
    shellTasks,
    allShellTasks,
    totalTaskCount,
    queuedTasks,
    runningTasks,
    stuckTask,
    stuckElapsedSeconds,
    pivots,
    tomes,
    refetchHistory,
    hostCredentials,
    allCredentials,
    networkHosts,
    hostFiles,
    hostProcessCount,
    hostShells,
    currentHostBeacons,
    lastKnowledgeSyncAt,
    refetchShell,
  } = useShellData(shellId, { historyOpen, hostsOpen });

  const notifiedMissingRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isShellMissing) {
      notifiedMissingRef.current = null;
      return;
    }
    if (notifiedMissingRef.current === shellId) return;
    notifiedMissingRef.current = shellId;
    onShellNotFound?.(shellId);
  }, [isShellMissing, onShellNotFound, shellId]);

  const { timeUntilCallback, isMissedCallback, isLateCheckin, callbackStats } =
    useCallbackTimer(beaconData, shellData?.node?.beacon?.interval);

  const reconnectOnly = useCallback(() => {
    refetchShell().catch(() => {});
  }, [refetchShell]);

  const bridgeHandlesRef = useRef<ShellTerminalHandles | null>(null);
  bridgeHandlesRef.current = {
    executeCode: () => false,
    setShellInput: () => {},
    getSessionInputs: () => "",
    sendCtrlC: () => {},
    sendCtrlR: () => {},
    clearTerminal: () => {},
    focusTerminal: () => {},
    reconnect: reconnectOnly,
    refetchShell,
    refetchHistory,
    setPortalId,
  };

  const stableHandles: ShellTerminalHandles = useMemo(
    () => ({
      executeCode: () => false,
      setShellInput: () => {},
      getSessionInputs: () => "",
      sendCtrlC: () => {},
      sendCtrlR: () => {},
      clearTerminal: () => {},
      focusTerminal: () => {},
      reconnect: () => bridgeHandlesRef.current?.reconnect(),
      refetchShell: () => bridgeHandlesRef.current?.refetchShell() ?? Promise.resolve(),
      refetchHistory: () => bridgeHandlesRef.current?.refetchHistory(),
      setPortalId: (v) => bridgeHandlesRef.current?.setPortalId(v),
    }),
    []
  );

  const telemetrySig = [
    shellId,
    loading,
    Boolean(error),
    shellData?.node?.id || "",
    shellData?.node?.closedAt || "",
    beaconData?.node?.lastSeenAt || "",
    portalId ?? "",
    activeUsers.length,
    shellTasks.length,
    allShellTasks.length,
    queuedTasks.length,
    runningTasks.length,
    pivots.length,
    hostShells.length,
    tomes.length,
    timeUntilCallback,
    isMissedCallback,
    isLateCheckin,
    lastKnowledgeSyncAt ?? "",
  ].join("|");

  const lastEmittedSigRef = useRef<string>("");
  useEffect(() => {
    if (lastEmittedSigRef.current === telemetrySig) {
      return;
    }
    lastEmittedSigRef.current = telemetrySig;
    onTelemetryUpdate(shellId, {
      shellId,
      loading,
      error,
      connectionError: null,
      shellData,
      beaconData,
      portalData,
      portalId,
      activeUsers,
      shellTasks,
      allShellTasks,
      totalTaskCount,
      queuedTasks,
      runningTasks,
      stuckTask,
      stuckElapsedSeconds,
      pivots,
      allCredentials,
      hostCredentials,
      networkHosts,
      hostFiles,
      hostProcessCount,
      hostShells,
      currentHostBeacons,
      tomes,
      localHistory: EMPTY_HISTORY,
      connectionStatus: "connected",
      isConnecting: false,
      isReplReady: false,
      isPromptBusy: false,
      timeUntilCallback,
      isMissedCallback,
      isLateCheckin,
      callbackStats,
      lastKnowledgeSyncAt,
      handles: stableHandles,
    });
  });

  return null;
};

export default ShellTerminalInstance;
