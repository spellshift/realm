import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import AlertError from "../../components/tavern-base-ui/AlertError";
import { AccessGate } from "../../components/access-gate";
import { AuthorizationContext } from "../../context/AuthorizationContext";
import { useShellData } from "./hooks/useShellData";
import { useCallbackTimer } from "./hooks/useCallbackTimer";
import { useShellTerminal } from "./hooks/useShellTerminal";
import { useTabHotkeys } from "./hooks/useTabHotkeys";
import ShellHeader from "./components/ShellHeader";
import ShellTerminal from "./components/ShellTerminal";
import ShellStatusBar from "./components/ShellStatusBar";
import InterpreterStatusBanner from "./components/InterpreterStatusBanner";
import MultiLineComposer, {
  hasShellExecutedRc,
  loadRcEnabled,
  loadRcScript,
  loadShellFontSize,
  markShellExecutedRc,
} from "./components/MultiLineComposer";
import SessionSettings from "./components/SessionSettings";
import ShellScratchpad from "./components/ShellScratchpad";
import ShellHistoryDrawer from "./components/ShellHistoryDrawer";
import ShellSidebar from "./components/ShellSidebar";
import ShellWalkthrough from "./components/ShellWalkthrough";
import HostsTreeDrawer from "../../components/hosts-tree/HostsTreeDrawer";
import eldritchLogo from "../../assets/eldrich.png";
import { Tabs, TabList, TabPanels, Tab, TabPanel, useToast, Tooltip } from "@chakra-ui/react";
import { useState, useEffect, useCallback, useRef, useContext } from "react";
import { useMutation } from "@apollo/client";
import SshTerminal from "./components/SshTerminal";
import PtyTerminal from "./components/PtyTerminal";
import GhostTerminal from "./components/GhostTerminal";
import TabContextMenu from "./components/TabContextMenu";
import { CLOSE_PIVOT_MUTATION, CLOSE_PORTAL_MUTATION, CREATE_SHELL_MUTATION } from "./graphql";
import {
  formatPivotTabLabel,
  hasPivotActivity,
  isMatchingPivotTarget,
} from "./utils/networkGraphUtils";
import { DEFAULT_RC_ALIASES_SCRIPT, registerUserSymbolsFromCode } from "./utils/eldritchLsp";
import { Ghost, Minus, SquareTerminal, Terminal } from "lucide-react";

export { formatPivotTabLabel };

export interface PortalTab {
  id: string;
  type: string;
  target: string;
  pivotId?: string;
  credentialId?: string;
  customTitle?: string;
}

const NUX_STORAGE_KEY = "tavern_shell_nux_dismissed_v1";
const PIVOT_TARGETS_STORAGE_KEY = "tavern_shell_pivot_targets_v1";
const PIVOT_CUSTOM_TITLES_STORAGE_KEY = "tavern_shell_pivot_custom_titles_v1";

const MainTabIcon: React.FC<{
  connectionStatus: string;
  isConnecting: boolean;
  closedAt?: string | null;
}> = ({ connectionStatus, isConnecting, closedAt }) => {
  if (closedAt || (!isConnecting && connectionStatus === "disconnected")) {
    return (
      <span
        data-testid="main-tab-disconnected-dot"
        className="w-2 h-2 rounded-full bg-red-500 inline-block shrink-0"
      />
    );
  }
  return (
    <img
      data-testid="main-tab-eldritch-icon"
      src={eldritchLogo}
      alt="Eldritch"
      className={`w-3.5 h-3.5 rounded-sm object-contain shrink-0 ${
        isConnecting || connectionStatus === "reconnecting" ? "animate-pulse" : ""
      }`}
    />
  );
};

const PortalTabIcon: React.FC<{
  isDisconnected: boolean;
  isConnecting: boolean;
  tabType: string;
}> = ({ isDisconnected, isConnecting, tabType }) => {
  if (isDisconnected) {
    return (
      <Tooltip label="Terminal session ended" hasArrow>
        <span
          data-testid="tab-disconnected-dot"
          className="w-2 h-2 rounded-full bg-red-500 inline-block shrink-0"
        />
      </Tooltip>
    );
  }
  const normalizedType = tabType.toLowerCase();
  if (normalizedType === "ssh") {
    return (
      <Terminal
        className={`w-3.5 h-3.5 ${isConnecting ? "text-amber-400 animate-pulse" : "text-purple-400"}`}
      />
    );
  }
  if (normalizedType === "ghost") {
    return (
      <Ghost
        className={`w-3.5 h-3.5 ${isConnecting ? "text-amber-400 animate-pulse" : "text-cyan-400"}`}
      />
    );
  }
  return (
    <SquareTerminal
      className={`w-3.5 h-3.5 ${isConnecting ? "text-amber-400 animate-pulse" : "text-emerald-400"}`}
    />
  );
};

interface PortalTabPanelContentProps {
  tab: PortalTab;
  portalId: number | null;
  shellId: string;
  isActive: boolean;
  layoutKey: string;
  fontSize: number;
  onConnectionStatusChange: (status: "connecting" | "connected" | "disconnected") => void;
  onPivotCreated: (createdPivotId: string) => void;
  onCloseTab: () => void;
}

const PortalTabPanelContent: React.FC<PortalTabPanelContentProps> = ({
  tab,
  portalId,
  shellId,
  isActive,
  layoutKey,
  fontSize,
  onConnectionStatusChange,
  onPivotCreated,
  onCloseTab,
}) => {
  if (tab.type === "ghost") {
    return (
      <GhostTerminal
        portalId={portalId || 0}
        isActive={isActive}
        layoutKey={layoutKey}
        fontSize={fontSize}
        onStatusChange={onConnectionStatusChange}
        onCloseTab={onCloseTab}
      />
    );
  }
  if (!portalId && !tab.pivotId) {
    return null;
  }
  if (tab.type === "ssh") {
    return (
      <SshTerminal
        portalId={portalId || 0}
        target={tab.target}
        credentialId={tab.credentialId}
        pivotId={tab.pivotId ? parseInt(tab.pivotId, 10) : undefined}
        shellId={shellId}
        isActive={isActive}
        layoutKey={layoutKey}
        fontSize={fontSize}
        onConnectionStatusChange={onConnectionStatusChange}
        onPivotCreated={onPivotCreated}
        onCloseTab={onCloseTab}
      />
    );
  }
  if (tab.type === "pty") {
    return (
      <PtyTerminal
        portalId={portalId || 0}
        pivotId={tab.pivotId ? parseInt(tab.pivotId, 10) : undefined}
        shellId={shellId}
        isActive={isActive}
        layoutKey={layoutKey}
        fontSize={fontSize}
        onConnectionStatusChange={onConnectionStatusChange}
        onPivotCreated={onPivotCreated}
        onCloseTab={onCloseTab}
      />
    );
  }
  return null;
};

const InlineTabRenameInput: React.FC<{
  inputRef: React.RefObject<HTMLInputElement>;
  tabLabel: string;
  value: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}> = ({ inputRef, tabLabel, value, onChange, onCommit, onCancel }) => (
  <input
    ref={inputRef}
    type="text"
    data-testid="inline-rename-tab-input"
    aria-label={`Rename ${tabLabel} tab`}
    value={value}
    onChange={(e) => onChange(e.target.value)}
    onKeyDown={(e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        onCommit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    }}
    onBlur={onCommit}
    onClick={(e) => e.stopPropagation()}
    onMouseDown={(e) => e.stopPropagation()}
    onDoubleClick={(e) => e.stopPropagation()}
    className="bg-[#12151c] text-white text-xs px-1.5 py-0.5 rounded border border-purple-500 focus:outline-none focus:ring-1 focus:ring-purple-500 min-w-[70px] max-w-[140px]"
  />
);

const ShellContent = () => {
  const { shellId } = useParams<{ shellId: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();
  const authContext = useContext(AuthorizationContext);
  const currentUserId = authContext?.data?.me?.id ? String(authContext.data.me.id) : undefined;
  const currentOperatorName = authContext?.data?.me?.name?.trim();

  // Workspace drawers & composer state
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [hostsOpen, setHostsOpen] = useState(false);

  const {
    loading,
    error,
    shellData,
    beaconData,
    portalId,
    setPortalId,
    activeUsers,
    shellTasks,
    allShellTasks,
    queuedTasks,
    runningTasks,
    stuckTask,
    stuckElapsedSeconds,
    pivots,
    tomes,
    refetchTomes,
    allCredentials,
    networkHosts,
    hostShells,
    currentHostBeacons,
    refetchHistory,
    refetchKnowledgeGraph,
    refetchShell,
  } = useShellData(shellId, { historyOpen, hostsOpen });

  const { timeUntilCallback, isMissedCallback, isLateCheckin, callbackStats } = useCallbackTimer(
    beaconData,
    shellData?.node?.beacon?.interval
  );

  const [portalTabs, setPortalTabs] = useState<PortalTab[]>([]);
  const [tabIndex, setTabIndex] = useState(0);
  const [tabStatuses, setTabStatuses] = useState<
    Record<string, "connecting" | "connected" | "disconnected">
  >({});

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
  const [sshModalInitialCredentialId, setSshModalInitialCredentialId] = useState<string | undefined>(
    undefined
  );
  const [showNuxBanner, setShowNuxBanner] = useState<boolean>(() => {
    try {
      return localStorage.getItem(NUX_STORAGE_KEY) !== "true";
    } catch {
      return true;
    }
  });

  const initializedPivotsShellRef = useRef<string | undefined>(undefined);
  const knownPivotIdsRef = useRef<Set<string>>(new Set());
  const tabSequenceRef = useRef<number>(0);
  const [pivotTargets, setPivotTargets] = useState<Record<string, string>>(() => {
    try {
      const raw = sessionStorage.getItem(PIVOT_TARGETS_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const pivotTargetsRef = useRef<Record<string, string>>(pivotTargets);
  pivotTargetsRef.current = pivotTargets;

  const [customTitles, setCustomTitles] = useState<Record<string, string>>(() => {
    try {
      const raw = sessionStorage.getItem(PIVOT_CUSTOM_TITLES_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const customTitlesRef = useRef<Record<string, string>>(customTitles);
  customTitlesRef.current = customTitles;

  const recordCustomTitle = useCallback((key: string, title?: string) => {
    if (!key) return;
    setCustomTitles((prev) => {
      const next = { ...prev };
      if (title && title.trim()) {
        next[key] = title.trim();
      } else {
        delete next[key];
      }
      customTitlesRef.current = next;
      try {
        sessionStorage.setItem(PIVOT_CUSTOM_TITLES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }, []);

  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean;
    x: number;
    y: number;
    tab: PortalTab | null;
  }>({
    isOpen: false,
    x: 0,
    y: 0,
    tab: null,
  });

  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabTitle, setEditingTabTitle] = useState<string>("");
  const editInputRef = useRef<HTMLInputElement>(null);

  const startEditingTab = useCallback((tab: PortalTab) => {
    setEditingTabId(tab.id);
    setEditingTabTitle(tab.customTitle || formatPivotTabLabel(tab));
  }, []);

  const handleRenameTab = useCallback(
    (tabId: string, newTitle: string) => {
      const trimmed = newTitle.trim();
      setPortalTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId) return t;
          if (t.pivotId) {
            recordCustomTitle(String(t.pivotId), trimmed || undefined);
          }
          recordCustomTitle(t.id, trimmed || undefined);
          return {
            ...t,
            customTitle: trimmed || undefined,
          };
        })
      );
    },
    [recordCustomTitle]
  );

  const handleResetTabName = useCallback(
    (tabId: string) => {
      setPortalTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId) return t;
          if (t.pivotId) {
            recordCustomTitle(String(t.pivotId), undefined);
          }
          recordCustomTitle(t.id, undefined);
          return {
            ...t,
            customTitle: undefined,
          };
        })
      );
    },
    [recordCustomTitle]
  );

  const commitInlineRename = useCallback(
    (tabId: string, newTitle: string) => {
      const trimmed = newTitle.trim();
      if (trimmed) {
        handleRenameTab(tabId, trimmed);
      } else {
        handleResetTabName(tabId);
      }
      setEditingTabId(null);
    },
    [handleRenameTab, handleResetTabName]
  );

  const cancelInlineRename = useCallback(() => {
    setEditingTabId(null);
  }, []);

  useEffect(() => {
    if (editingTabId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingTabId]);

  const recordPivotTarget = useCallback((pivotIdStr: string, target: string) => {
    if (!pivotIdStr || !target || target.toUpperCase() === "PTY") return;
    setPivotTargets((prev) => {
      if (prev[pivotIdStr] === target) return prev;
      const next = { ...prev, [pivotIdStr]: target };
      pivotTargetsRef.current = next;
      try {
        sessionStorage.setItem(PIVOT_TARGETS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }, []);

  const handleDismissNuxBanner = useCallback(() => {
    setShowNuxBanner(false);
    try {
      localStorage.setItem(NUX_STORAGE_KEY, "true");
    } catch {
      // Ignore storage error
    }
  }, []);

  const handleTabConnectionStatusChange = useCallback(
    (tabId: string, status: "connecting" | "connected" | "disconnected") => {
      setTabStatuses((prev) => ({ ...prev, [tabId]: status }));
    },
    []
  );

  // Reset tab state when navigating between different shells
  useEffect(() => {
    setPortalTabs([]);
    setTabIndex(0);
    setTabStatuses({});
    initializedPivotsShellRef.current = undefined;
    knownPivotIdsRef.current = new Set();
  }, [shellId]);

  const handleBindTabPivotId = useCallback(
    (tabId: string, createdPivotId: string) => {
      const pidStr = String(createdPivotId);
      knownPivotIdsRef.current.add(pidStr);
      setPortalTabs((prev) => {
        const withoutDuplicate = prev.filter(
          (t) => t.id === tabId || String(t.pivotId) !== pidStr
        );
        return withoutDuplicate.map((t) => {
          if (t.id !== tabId) return t;
          if (t.customTitle) {
            recordCustomTitle(pidStr, t.customTitle);
          }
          if (t.target && t.target !== "PTY") {
            recordPivotTarget(pidStr, t.target);
          }
          return {
            ...t,
            pivotId: pidStr,
          };
        });
      });
      refetchHistory();
      refetchKnowledgeGraph();
    },
    [recordPivotTarget, recordCustomTitle, refetchHistory, refetchKnowledgeGraph]
  );

  const handleOpenPortalTab = useCallback(
    (
      type: string,
      target: string,
      pivotId?: string,
      focusNewTab = true,
      credentialId?: string
    ) => {
      const normalizedType = type.toLowerCase();
      const rememberedTarget =
        pivotId && normalizedType === "pty"
          ? pivotTargetsRef.current[String(pivotId)]
          : undefined;
      const rememberedCustomTitle =
        pivotId ? customTitlesRef.current[String(pivotId)] : undefined;
      const cleanedTarget =
        normalizedType === "pty"
          ? rememberedTarget || (target || "PTY").replace(/^PTY\s*#\d+$/i, "PTY")
          : target;
      if (pivotId) {
        knownPivotIdsRef.current.add(String(pivotId));
        if (cleanedTarget && cleanedTarget !== "PTY" && normalizedType === "pty") {
          recordPivotTarget(String(pivotId), cleanedTarget);
        }
        if (rememberedCustomTitle) {
          recordCustomTitle(String(pivotId), rememberedCustomTitle);
        }
      }
      setPortalTabs((prev) => {
        // 0. If opening without pivotId (e.g. user clicked Connect), check if an unbound tab for this target is already open
        if (!pivotId && normalizedType !== "ghost") {
          const existingUnboundIdx = prev.findIndex(
            (t) =>
              !t.pivotId &&
              t.type === normalizedType &&
              isMatchingPivotTarget(normalizedType, t.target, cleanedTarget)
          );
          if (existingUnboundIdx !== -1) {
            if (focusNewTab) {
              setTabIndex(existingUnboundIdx + 1);
            }
            return prev;
          }
        }

        // 1. Check if a tab already exists for this exact pivotId or deterministic id
        const deterministicId = pivotId ? `pivot-${pivotId}` : undefined;
        const existingByPivotIdx = prev.findIndex(
          (t) =>
            (pivotId && String(t.pivotId) === String(pivotId)) ||
            (deterministicId && t.id === deterministicId)
        );
        if (existingByPivotIdx !== -1) {
          if (focusNewTab) {
            setTabIndex(existingByPivotIdx + 1);
          }
          return prev;
        }

        // 2. If a pivotId arrived (e.g. from GraphQL poll) for an already-open tab that hasn't bound its pivotId yet,
        // bind the pivotId in place without changing tab.id (preserving the mounted terminal & WebSocket).
        if (pivotId) {
          const pendingIdx = prev.findIndex(
            (t) =>
              !t.pivotId &&
              t.type === normalizedType &&
              isMatchingPivotTarget(normalizedType, t.target, target)
          );
          const targetPendingIdx =
            pendingIdx !== -1
              ? pendingIdx
              : prev.filter((t) => !t.pivotId && t.type === normalizedType).length === 1
              ? prev.findIndex((t) => !t.pivotId && t.type === normalizedType)
              : -1;

          if (targetPendingIdx !== -1) {
            const next = [...prev];
            const resolvedTarget =
              next[targetPendingIdx].target && next[targetPendingIdx].target !== "PTY"
                ? next[targetPendingIdx].target
                : cleanedTarget;
            if (normalizedType === "pty" && resolvedTarget && resolvedTarget !== "PTY") {
              recordPivotTarget(String(pivotId), resolvedTarget);
            }
            const resolvedCustomTitle =
              next[targetPendingIdx].customTitle || rememberedCustomTitle;
            if (resolvedCustomTitle) {
              recordCustomTitle(String(pivotId), resolvedCustomTitle);
            }
            next[targetPendingIdx] = {
              ...next[targetPendingIdx],
              pivotId: String(pivotId),
              target: resolvedTarget,
              customTitle: resolvedCustomTitle,
            };
            if (focusNewTab) {
              setTabIndex(targetPendingIdx + 1);
            }
            return next;
          }
        }

        tabSequenceRef.current += 1;
        const id = deterministicId || `${normalizedType}-${cleanedTarget}-${Date.now()}-${tabSequenceRef.current}`;
        const newTabs = [
          ...prev,
          {
            id,
            type: normalizedType,
            target: cleanedTarget,
            pivotId: pivotId ? String(pivotId) : undefined,
            credentialId,
            customTitle: rememberedCustomTitle,
          },
        ];
        if (focusNewTab) {
          setTabIndex(newTabs.length);
        }
        return newTabs;
      });
    },
    [recordPivotTarget, recordCustomTitle]
  );

  const handleClosePortalTab = useCallback(
    (tabId: string, e?: React.MouseEvent) => {
      if (e) {
        e.stopPropagation();
      }
      setPortalTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx === -1) return prev;
        const closingTab = prev[idx];
        if (closingTab?.pivotId && closingTab.target && closingTab.target !== "PTY") {
          recordPivotTarget(String(closingTab.pivotId), closingTab.target);
        }
        if (!closingTab?.pivotId) {
          recordCustomTitle(tabId, undefined);
        }
        const next = prev.filter((t) => t.id !== tabId);
        setTabIndex((currentTabIdx) => {
          if (currentTabIdx === idx + 1) {
            return Math.max(0, currentTabIdx - 1);
          }
          if (currentTabIdx > idx + 1) {
            return currentTabIdx - 1;
          }
          return currentTabIdx;
        });
        return next;
      });
      setTabStatuses((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
    },
    [recordPivotTarget, recordCustomTitle]
  );

  // Populate active pivots on initial load without hijacking focus from the main REPL tab
  // unless a specific pivotId search param was requested when switching hosts.
  useEffect(() => {
    if (!shellData?.node?.pivots?.edges) return;
    const isInitialLoad = initializedPivotsShellRef.current !== shellId;
    initializedPivotsShellRef.current = shellId;
    const requestedPivotId = searchParams.get("pivotId");

    shellData.node.pivots.edges.forEach((edge: any) => {
      const pivot = edge.node;
      if (!pivot?.id || !hasPivotActivity(pivot)) return;
      const pivotIdStr = String(pivot.id);
      const alreadyKnown = knownPivotIdsRef.current.has(pivotIdStr);
      knownPivotIdsRef.current.add(pivotIdStr);

      const isRequested = Boolean(requestedPivotId && pivotIdStr === String(requestedPivotId));
      if ((!pivot.closedAt && !alreadyKnown) || isRequested) {
        const label =
          pivot.kind?.toUpperCase() === "PTY" ? "PTY" : pivot.destination;
        handleOpenPortalTab(
          pivot.kind.toLowerCase(),
          label,
          pivotIdStr,
          !isInitialLoad || isRequested
        );
      }
    });

    if (requestedPivotId) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete("pivotId");
      setSearchParams(nextParams, { replace: true });
    }
  }, [shellData, shellId, searchParams, setSearchParams, handleOpenPortalTab]);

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
    executeCode: submitShellCode,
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
    (type, target, pivotId) => handleOpenPortalTab(type, target, pivotId, true),
    () => {
      refetchHistory();
      refetchKnowledgeGraph();
    },
    allShellTasks.length > 0 ? allShellTasks : shellTasks,
    shellFontSize,
    portalId
  );

  const completedTaskIdSet = new Set(completedTaskIds);
  const activeQueuedTasks = queuedTasks.filter((t) => !completedTaskIdSet.has(String(t.id)));
  const activeRunningTasks = runningTasks.filter((t) => !completedTaskIdSet.has(String(t.id)));
  const isPromptBusy =
    activeQueuedTasks.length > 0 || activeRunningTasks.length > 0 || isAwaitingCommand;

  // Automatically execute the shared RC script the first time a user connects to a shell when RC is toggled on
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
    if (submitShellCode(rcCode)) {
      markShellExecutedRc(shellId);
    }
  }, [
    shellId,
    rcEnabled,
    rcCode,
    isReplReady,
    connectionStatus,
    shellData?.node?.closedAt,
    submitShellCode,
  ]);

  // Keep autocomplete aware of user defined functions and variables in RC script
  useEffect(() => {
    const codeToRegister = rcCode && rcCode.trim() ? rcCode : DEFAULT_RC_ALIASES_SCRIPT;
    registerUserSymbolsFromCode(codeToRegister);
  }, [rcCode]);

  const totalTabs = 1 + portalTabs.length;
  useTabHotkeys(totalTabs, setTabIndex);

  useEffect(() => {
    if (tabIndex === 0 && !composerOpen && !scratchpadOpen) {
      setTimeout(() => focusTerminal(), 0);
    }
  }, [tabIndex, composerOpen, scratchpadOpen, focusTerminal]);

  const [closePortalMutation] = useMutation(CLOSE_PORTAL_MUTATION);
  const [closePivotMutation] = useMutation(CLOSE_PIVOT_MUTATION);
  const [closingPivotIds, setClosingPivotIds] = useState<string[]>([]);
  const [createShellMutation, { loading: isSpawningShell }] = useMutation(CREATE_SHELL_MUTATION);

  const handleSpawnFreshShell = useCallback(async () => {
    const beaconId =
      shellData?.node?.beacon?.id || beaconData?.node?.id || beaconData?.id;
    if (!beaconId) {
      toast({
        title: "Cannot spawn new shell",
        description: "Beacon ID is not available for this shell session.",
        status: "warning",
        duration: 4000,
        isClosable: true,
      });
      return;
    }
    try {
      const response = await createShellMutation({
        variables: { beaconId },
      });
      const newShellId = response.data?.createShell?.id;
      if (newShellId) {
        toast({
          title: "New shell created",
          description: `Switched to Shell #${newShellId} with a clean Eldritch interpreter.`,
          status: "success",
          duration: 4000,
          isClosable: true,
        });
        navigate(`/shells/${newShellId}`);
      }
    } catch (err: any) {
      toast({
        title: "Failed to spawn new shell",
        description: err?.message || "An error occurred while creating a new shell.",
        status: "error",
        duration: 5000,
        isClosable: true,
      });
    }
  }, [
    shellData?.node?.beacon?.id,
    beaconData?.node?.id,
    beaconData?.id,
    createShellMutation,
    navigate,
    toast,
  ]);

  const handleCreateShellOnHost = useCallback(
    async ({ hostName, beaconId }: { hostId?: string; hostName?: string; beaconId?: string }) => {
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
        const response = await createShellMutation({
          variables: { beaconId },
        });
        const newShellId = response.data?.createShell?.id;
        if (newShellId) {
          toast({
            title: "New shell created",
            description: `Opened Shell #${newShellId}${hostName ? ` on ${hostName}` : ""}.`,
            status: "success",
            duration: 3000,
            isClosable: true,
          });
          navigate(`/shells/${newShellId}`);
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
    [createShellMutation, navigate, toast]
  );

  const handleExport = () => {
    const inputs = getSessionInputs();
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
  };

  const handleNewPortal = () => {
    setTabIndex(0);
    submitShellCode("portal.create()");
    setTimeout(() => focusTerminal(), 0);
  };

  const handleClosePortal = async () => {
    if (!portalId) return;
    try {
      await closePortalMutation({ variables: { id: portalId } });
      setPortalId(null);
      toast({
        title: "Portal closed",
        description: "The active portal has been closed.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch (err: any) {
      toast({
        title: "Failed to close portal",
        description: err?.message || "An error occurred while closing the portal.",
        status: "error",
        duration: 5000,
        isClosable: true,
      });
    }
  };

  const handleSshConnect = (target: string, credentialId?: string) => {
    handleOpenPortalTab("ssh", target, undefined, true, credentialId);
  };

  const handlePtyOpen = () => {
    handleOpenPortalTab("pty", "PTY", undefined, true);
  };

  const handleGhostOpen = () => {
    handleOpenPortalTab("ghost", "Ghost", undefined, true);
  };

  const handleClosePivot = useCallback(
    async (pivot: { id: string; kind?: string; destination?: string }) => {
      const pivotIdStr = String(pivot.id);
      if (!pivotIdStr) return;

      setClosingPivotIds((prev) =>
        prev.includes(pivotIdStr) ? prev : [...prev, pivotIdStr]
      );

      const matchingTabIds = portalTabs
        .filter(
          (t) =>
            String(t.pivotId) === pivotIdStr || t.id === `pivot-${pivotIdStr}`
        )
        .map((t) => t.id);
      for (const tabId of matchingTabIds) {
        handleClosePortalTab(tabId);
      }

      try {
        await closePivotMutation({ variables: { pivotID: pivotIdStr } });
        await Promise.allSettled([refetchHistory(), refetchKnowledgeGraph()]);
        const isPty = String(pivot.kind || "").toLowerCase() === "pty";
        toast({
          title: isPty ? "PTY closed" : "Pivot closed",
          description: isPty
            ? "The PTY session has been terminated."
            : `Closed pivot ${pivot.destination || `#${pivotIdStr}`}.`,
          status: "success",
          duration: 3000,
          isClosable: true,
        });
      } catch (err: any) {
        toast({
          title: "Failed to close session",
          description:
            err?.message || "An error occurred while closing the pivot.",
          status: "error",
          duration: 5000,
          isClosable: true,
        });
      } finally {
        setClosingPivotIds((prev) => prev.filter((id) => id !== pivotIdStr));
      }
    },
    [
      portalTabs,
      handleClosePortalTab,
      closePivotMutation,
      refetchHistory,
      refetchKnowledgeGraph,
      toast,
    ]
  );

  const handleLoadIntoComposer = useCallback((code: string) => {
    setTabIndex(0);
    setComposerCode(code);
    setActiveBottomPanel("composer");
  }, []);

  const handleRunCodeFromDrawer = useCallback(
    (code: string) => {
      setTabIndex(0);
      submitShellCode(code);
    },
    [submitShellCode]
  );

  const handleReconnect = useCallback(() => {
    if (!shellData?.node?.id) {
      refetchShell().catch(() => {});
    }
    reconnect();
  }, [shellData?.node?.id, refetchShell, reconnect]);

  if (connectionError) {
    return (
      <div style={{ padding: "20px" }}>
        <AlertError label="Shell Connection Failed" details={connectionError} />
      </div>
    );
  }

  const isConnecting = (loading || isInitialConnecting) && !shellData?.node?.closedAt;
  const useTabs = portalTabs.length > 0;

  return (
    <div className="shell-font-onest flex flex-col h-screen w-full overflow-hidden bg-[#11131a] text-[#d4d4d4]">
      <ShellWalkthrough
          isOpen={showNuxBanner && !isConnecting && !shellData?.node?.closedAt}
          onDismiss={handleDismissNuxBanner}
          onOpenComposer={() => {
            setActiveBottomPanel("composer");
          }}
          onCloseComposer={() => {
            setActiveBottomPanel((prev) => (prev === "composer" ? null : prev));
          }}
          onOpenScratchpad={() => {
            setActiveBottomPanel("scratchpad");
          }}
          onCloseScratchpad={() => {
            setActiveBottomPanel((prev) => (prev === "scratchpad" ? null : prev));
          }}
          onOpenSessionSettings={() => {
            setActiveBottomPanel("settings");
          }}
          onCloseSessionSettings={() => {
            setActiveBottomPanel((prev) => (prev === "settings" ? null : prev));
          }}
          onOpenAccessDrawer={() => {
            setHostsOpen(true);
            setHistoryOpen(false);
          }}
          onCloseAccessDrawer={() => {
            setHostsOpen(false);
          }}
          onPortalStepChange={setActionsMenuTourOpen}
          onQueueStepChange={setQueueTourOpen}
        />
        <ShellHeader
          shellData={shellData}
          activeUsers={activeUsers}
          portalId={portalId}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
          onExport={handleExport}
          onNewPortal={handleNewPortal}
          onClosePortal={handleClosePortal}
          onSshConnect={handleSshConnect}
          onPtyOpen={handlePtyOpen}
          onGhostOpen={handleGhostOpen}
          onSendCtrlC={sendCtrlC}
          onSendCtrlR={sendCtrlR}
          historyOpen={historyOpen}
          onToggleHistory={() => {
            setHistoryOpen((prev) => !prev);
            setHostsOpen(false);
          }}
          historyCount={shellTasks.length}
          activeQueueCount={activeQueuedTasks.length + activeRunningTasks.length}
          pivotCount={pivots.filter((p) => !p.closedAt).length}
          hostsOpen={hostsOpen}
          onToggleHosts={() => {
            setHostsOpen((prev) => !prev);
            setHistoryOpen(false);
          }}
          credentials={allCredentials}
          hosts={networkHosts}
          onCredentialCreated={() => refetchKnowledgeGraph()}
          sshModalOpenExternal={sshModalOpenExternal}
          sshModalInitialTarget={sshModalInitialTarget}
          sshModalInitialCredentialId={sshModalInitialCredentialId}
          onCloseSshModalExternal={() => {
            setSshModalOpenExternal(false);
            setSshModalInitialTarget("");
            setSshModalInitialCredentialId(undefined);
          }}
          onLoadIntoComposer={handleLoadIntoComposer}
          composerOpen={composerOpen}
          onToggleComposer={() => {
            setActiveBottomPanel((prev) => (prev === "composer" ? null : "composer"));
          }}
          onSpawnFreshShell={handleSpawnFreshShell}
          onReplayTutorial={() => {
            setHistoryOpen(false);
            setHostsOpen(false);
            setShowNuxBanner(true);
          }}
          actionsMenuTourOpen={actionsMenuTourOpen}
        />

        {/* Main Workspace Row: Terminal/Pivots + Optional Drawers */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <ShellSidebar isOpen={sidebarOpen} />
          <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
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
              onSpawnFreshShell={handleSpawnFreshShell}
              isSpawningShell={isSpawningShell}
              onReconnect={handleReconnect}
            />
            <Tabs
              index={tabIndex}
              onChange={(index) => setTabIndex(index)}
              variant="enclosed"
              flex="1"
              display="flex"
              flexDirection="column"
              overflow="hidden"
            >
              <TabList
                bg="#111827"
                borderBottomColor="#1f2937"
                display={useTabs ? "flex" : "none"}
                overflowX="auto"
                overflowY="hidden"
                className="bg-gray-900 border-b border-gray-800 gap-1 px-2 pt-1 pb-0"
              >
                <Tab
                  onMouseDown={(e) => e.preventDefault()}
                  _selected={{
                    color: "white",
                    bg: "#1f2937",
                    borderColor: "#374151",
                    borderBottomColor: "transparent",
                  }}
                  color="#9ca3af"
                  borderColor="transparent"
                  className="text-xs font-medium px-3 py-1.5 rounded-t-md"
                >
                  <span className="flex items-center gap-1.5">
                    <MainTabIcon
                      connectionStatus={connectionStatus}
                      isConnecting={isConnecting}
                      closedAt={shellData?.node?.closedAt}
                    />
                    <span>{shellData?.node?.beacon?.name ?? "Eldritch Shell"}</span>
                  </span>
                </Tab>

                {portalTabs.map((tab) => {
                  const status = tabStatuses[tab.id];
                  const isDisconnected = status === "disconnected";
                  const isTabConnecting = status === "connecting";
                  const tabLabel = formatPivotTabLabel(tab);
                  const isEditing = editingTabId === tab.id;

                  return (
                    <Tab
                      key={tab.id}
                      onMouseDown={(e) => {
                        if (isEditing) return;
                        e.preventDefault();
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setContextMenu({
                          isOpen: true,
                          x: e.clientX,
                          y: e.clientY,
                          tab,
                        });
                      }}
                      onDoubleClick={() => {
                        if (!isEditing) {
                          startEditingTab(tab);
                        }
                      }}
                      _selected={{
                        color: "white",
                        bg: "#1f2937",
                        borderColor: "#374151",
                        borderBottomColor: "transparent",
                      }}
                      color="#9ca3af"
                      borderColor="transparent"
                      className="text-xs font-medium px-3 py-1.5 rounded-t-md group"
                    >
                      <span className="flex items-center gap-1.5">
                        <PortalTabIcon
                          isDisconnected={isDisconnected}
                          isConnecting={isTabConnecting}
                          tabType={tab.type}
                        />

                        {isEditing ? (
                          <InlineTabRenameInput
                            inputRef={editInputRef}
                            tabLabel={tabLabel}
                            value={editingTabTitle}
                            onChange={setEditingTabTitle}
                            onCommit={() => commitInlineRename(tab.id, editingTabTitle)}
                            onCancel={cancelInlineRename}
                          />
                        ) : (
                          <span
                            className={isDisconnected ? "line-through text-gray-400" : ""}
                            title="Double-click to rename"
                          >
                            {tabLabel}
                          </span>
                        )}

                        {isDisconnected && (
                          <span className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 text-[10px] font-semibold">
                            Ended
                          </span>
                        )}

                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={`Minimize ${tabLabel} tab`}
                          title="Minimize"
                          onClick={(e) => handleClosePortalTab(tab.id, e)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              handleClosePortalTab(tab.id);
                            }
                          }}
                          className="ml-1 p-0.5 rounded hover:bg-gray-700 text-gray-400 hover:text-white transition-colors"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </span>
                      </span>
                    </Tab>
                  );
                })}
              </TabList>

              <TabPanels flex="1" display="flex" flexDirection="column" overflow="hidden">
                <TabPanel
                  flex="1"
                  p={0}
                  display="flex"
                  flexDirection="column"
                  overflow="hidden"
                  _hidden={{ display: "none" }}
                >
                  <ShellTerminal
                    termRef={termRef}
                    fontSize={shellFontSize}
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
                </TabPanel>

                {portalTabs.map((tab, idx) => (
                  <TabPanel
                    key={tab.id}
                    flex="1"
                    p={0}
                    display="flex"
                    flexDirection="column"
                    overflow="hidden"
                    _hidden={{ display: "none" }}
                  >
                    <PortalTabPanelContent
                      tab={tab}
                      portalId={portalId}
                      shellId={shellId || ""}
                      isActive={tabIndex === idx + 1}
                      layoutKey={`${historyOpen}:${hostsOpen}:${composerOpen}:${sessionSettingsOpen}:${scratchpadOpen}:${shellFontSize}`}
                      fontSize={shellFontSize}
                      onConnectionStatusChange={(status) =>
                        handleTabConnectionStatusChange(tab.id, status)
                      }
                      onPivotCreated={(createdPivotId) =>
                        handleBindTabPivotId(tab.id, String(createdPivotId))
                      }
                      onCloseTab={() => handleClosePortalTab(tab.id)}
                    />
                  </TabPanel>
                ))}
              </TabPanels>
            </Tabs>
            <MultiLineComposer
              isOpen={composerOpen}
              onToggle={() =>
                setActiveBottomPanel((prev) => (prev === "composer" ? null : "composer"))
              }
              code={composerCode}
              onChange={setComposerCode}
              onRunCode={(code) => {
                setTabIndex(0);
                submitShellCode(code);
              }}
              disabled={!!shellData?.node?.closedAt}
              tomes={tomes}
              fontSize={shellFontSize}
              defaultAuthor={currentOperatorName || shellData?.node?.owner?.name}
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
                setActiveBottomPanel((prev) => (prev === "settings" ? null : "settings"))
              }
              onClose={() =>
                setActiveBottomPanel((prev) => (prev === "settings" ? null : prev))
              }
              disabled={!!shellData?.node?.closedAt}
              tomes={tomes}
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
                setActiveBottomPanel((prev) => (prev === "scratchpad" ? null : "scratchpad"))
              }
              shellId={shellId}
              fontSize={shellFontSize}
            />
          </div>

          <HostsTreeDrawer
            isOpen={hostsOpen}
            onClose={() => setHostsOpen(false)}
            hosts={networkHosts}
            shells={hostShells}
            currentHostBeacons={currentHostBeacons}
            shellTasks={allShellTasks}
            pivots={pivots.map((p) => ({
              ...p,
              customTitle: customTitles[String(p.id)],
            }))}
            currentHostId={shellData?.node?.beacon?.host?.id}
            currentHostName={shellData?.node?.beacon?.host?.name}
            currentHostIp={shellData?.node?.beacon?.host?.primaryIP}
            currentShellId={shellId}
            currentUserId={currentUserId}
            currentUserName={currentOperatorName}
            availableCredentials={allCredentials}
            portalOpen={Boolean(portalId)}
            onOpenPty={handlePtyOpen}
            onOpenGhost={handleGhostOpen}
            onSelectShell={(targetShellId) => {
              if (String(targetShellId) !== String(shellId)) {
                navigate(`/shells/${targetShellId}`);
              }
            }}
            onCreateShellForHost={handleCreateShellOnHost}
            onSelectPivot={(pivot, targetShellId) => {
              if (targetShellId && String(targetShellId) !== String(shellId)) {
                navigate(`/shells/${targetShellId}?pivotId=${pivot.id}`);
                return;
              }
              const isPty = String(pivot.kind || "").toLowerCase() === "pty";
              handleOpenPortalTab(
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
            onClosePivot={handleClosePivot}
            closingPivotIds={closingPivotIds}
            onHostSaved={() => refetchKnowledgeGraph()}
            onCredentialCreated={() => refetchKnowledgeGraph()}
          />

          <ShellHistoryDrawer
            isOpen={historyOpen}
            onClose={() => setHistoryOpen(false)}
            shellTasks={shellTasks}
            allShellTasks={allShellTasks}
            currentShellId={shellId}
            onRunCode={handleRunCodeFromDrawer}
            onLoadIntoComposer={handleLoadIntoComposer}
            onSelectShell={(targetShellId) => navigate(`/shells/${targetShellId}`)}
          />
        </div>

        <ShellStatusBar
          portalId={portalId}
          timeUntilCallback={timeUntilCallback}
          isMissedCallback={isMissedCallback}
          callbackStats={callbackStats}
          connectionStatus={connectionStatus}
          connectionMessage={connectionMessage}
          isConnecting={isConnecting}
          closedAt={shellData?.node?.closedAt}
          queuedCount={activeQueuedTasks.length}
          runningCount={activeRunningTasks.length}
          queuedTasks={activeQueuedTasks}
          runningTasks={activeRunningTasks}
          queueTourOpen={queueTourOpen}
          sessionSettingsOpen={sessionSettingsOpen}
          onToggleSessionSettings={() => {
            setActiveBottomPanel((prev) => (prev === "settings" ? null : "settings"));
          }}
          composerOpen={composerOpen}
          onToggleComposer={() => {
            setActiveBottomPanel((prev) => (prev === "composer" ? null : "composer"));
          }}
          scratchpadOpen={scratchpadOpen}
          onToggleScratchpad={() => {
            setActiveBottomPanel((prev) => (prev === "scratchpad" ? null : "scratchpad"));
          }}
          onNewPortal={handleNewPortal}
          onClosePortal={handleClosePortal}
          onReconnect={handleReconnect}
        />

        <TabContextMenu
          isOpen={contextMenu.isOpen}
          x={contextMenu.x}
          y={contextMenu.y}
          tabLabel={contextMenu.tab ? formatPivotTabLabel(contextMenu.tab) : ""}
          hasCustomName={Boolean(contextMenu.tab?.customTitle)}
          onClose={() => setContextMenu((prev) => ({ ...prev, isOpen: false }))}
          onRename={() => {
            if (contextMenu.tab) {
              startEditingTab(contextMenu.tab);
            }
          }}
          onResetName={() => {
            if (contextMenu.tab) {
              handleResetTabName(contextMenu.tab.id);
            }
          }}
          onMinimize={() => {
            if (contextMenu.tab) {
              handleClosePortalTab(contextMenu.tab.id);
            }
          }}
        />
      </div>
  );
};

const Shell = () => (
  <AccessGate>
    <ShellContent />
  </AccessGate>
);

export default Shell;
