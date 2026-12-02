import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { useClusterStripTransitions } from "../hooks/useClusterStripTransitions";
import { useHostClusterDrag } from "../hooks/useHostClusterDrag";
import { KnowledgeHostItem, KnowledgeShellItem, ShellPivotItem } from "../hooks/useShellData";
import {
  HostClusterGroup,
  LauncherBeaconOption,
  NetworkHostDraft,
  WorkspaceTab,
} from "../utils/workspaceClusterUtils";
import HostClusterChip from "./HostClusterChip";
import HostSwitcherPopover from "./HostSwitcherPopover";
import NewTabLauncherPopover from "./NewTabLauncherPopover";
import ShellTooltip from "./ShellTooltip";

export interface HostClusterBarProps {
  clusters: HostClusterGroup[];
  activeTabId: string | null;
  revealTabIdRef: React.RefObject<string | null>;
  launcherOptions: LauncherBeaconOption[];
  pivotHosts?: KnowledgeHostItem[];
  hostShells?: KnowledgeShellItem[];
  pivots?: ShellPivotItem[];
  openShellIds: Set<string>;
  closingTabIds?: string[];
  editingTabId?: string | null;
  editingTabTitle?: string;
  editInputRef?: React.RefObject<HTMLInputElement>;
  onChangeEditingTitle?: (value: string) => void;
  onCommitRename?: (tabId: string, title: string) => void;
  onCancelRename?: () => void;
  onStartRename?: (tab: WorkspaceTab) => void;
  onFocusTab: (tab: WorkspaceTab) => void;
  onCloseTab: (tab: WorkspaceTab) => void;
  onReorderHosts: (orderedHostIds: string[]) => void;
  onSelectLauncherBeacon: (option: LauncherBeaconOption) => void;
  onSelectLauncherPty?: (option: LauncherBeaconOption) => void;
  onSelectLauncherPivotHost?: (host: KnowledgeHostItem) => void;
  onCreateNetworkHost?: (draft: NetworkHostDraft) => void;
  onContextMenuTab?: (e: React.MouseEvent, tab: WorkspaceTab) => void;
}

const HostClusterBar: React.FC<HostClusterBarProps> = ({
  clusters,
  activeTabId,
  revealTabIdRef,
  launcherOptions,
  pivotHosts = [],
  hostShells = [],
  pivots = [],
  openShellIds,
  closingTabIds = [],
  editingTabId = null,
  editingTabTitle = "",
  editInputRef,
  onChangeEditingTitle,
  onCommitRename,
  onCancelRename,
  onStartRename,
  onFocusTab,
  onCloseTab,
  onReorderHosts,
  onSelectLauncherBeacon,
  onSelectLauncherPty,
  onSelectLauncherPivotHost,
  onCreateNetworkHost,
  onContextMenuTab,
}) => {
  const stripRef = useRef<HTMLDivElement>(null);
  const plusBtnRef = useRef<HTMLButtonElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [stageFanHostId, setStageFanHostId] = useState<string | null>(null);
  const [stagePos, setStagePos] = useState<{ left: number; top: number }>({ left: 48, top: 38 });
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [launcherPos, setLauncherPos] = useState<{ left: number; top: number }>({
    left: 48,
    top: 42,
  });

  const clearStageFanTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleStageFanAutoClose = useCallback(
    (hostId: string) => {
      clearStageFanTimer();
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        setStageFanHostId((prev) => (prev === hostId ? null : prev));
      }, 1050);
    },
    [clearStageFanTimer]
  );

  const closeAllMenus = useCallback(() => {
    clearStageFanTimer();
    setStageFanHostId(null);
    setLauncherOpen(false);
  }, [clearStageFanTimer]);

  const { beginHostClusterDrag, draggingHostId, isDraggingRef } = useHostClusterDrag(
    stripRef,
    closeAllMenus,
    onReorderHosts
  );

  const transitionSig = useMemo(
    () =>
      clusters
        .map(
          (c) =>
            `${c.hostId}:${c.displayedTab.id}:${c.displayedTab.customTitle || ""}:${c.isActiveCluster}:${c.tabs.length}`
        )
        .join("|"),
    [clusters]
  );

  const { captureSnapshotBeforeMutation } = useClusterStripTransitions(
    stripRef,
    revealTabIdRef,
    isDraggingRef,
    transitionSig
  );

  const activeStageCluster = useMemo(
    () => (stageFanHostId ? clusters.find((c) => c.hostId === stageFanHostId) || null : null),
    [clusters, stageFanHostId]
  );

  useEffect(() => {
    if (stageFanHostId && !activeStageCluster) {
      clearStageFanTimer();
      setStageFanHostId(null);
    }
  }, [stageFanHostId, activeStageCluster, clearStageFanTimer]);

  useEffect(() => {
    if (!stageFanHostId) return;
    const anchor = stripRef.current?.querySelector<HTMLElement>(
      `[data-stage-anchor="${stageFanHostId}"]`
    );
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const maxW = typeof window !== "undefined" ? window.innerWidth : 1200;
    setStagePos({
      left: Math.max(8, Math.min(rect.left, Math.max(8, maxW - 284))),
      top: Math.max(32, rect.bottom - 2),
    });
  }, [stageFanHostId, clusters]);

  useEffect(() => {
    if (!launcherOpen || !plusBtnRef.current) return;
    const rect = plusBtnRef.current.getBoundingClientRect();
    const maxW = typeof window !== "undefined" ? window.innerWidth : 1200;
    setLauncherPos({
      left: Math.max(8, Math.min(rect.left, Math.max(8, maxW - 364))),
      top: Math.max(36, rect.bottom + 4),
    });
  }, [launcherOpen, clusters]);

  useEffect(() => {
    if (!stageFanHostId && !launcherOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeAllMenus();
      }
    };
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest("#stage-fan-popover") ||
        target.closest("[data-stage-anchor]") ||
        target.closest("[data-testid='new-tab-launcher-popover']") ||
        target.closest("[data-testid='open-launcher-btn']")
      ) {
        return;
      }
      closeAllMenus();
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [stageFanHostId, launcherOpen, closeAllMenus]);

  useEffect(() => {
    return () => clearStageFanTimer();
  }, [clearStageFanTimer]);

  const handleToggleHostMenu = (hostId: string) => {
    clearStageFanTimer();
    setLauncherOpen(false);
    setStageFanHostId((prev) => (prev === hostId ? null : hostId));
  };

  const handleFocusFromCluster = (tab: WorkspaceTab) => {
    captureSnapshotBeforeMutation();
    closeAllMenus();
    onFocusTab(tab);
  };

  const handleFocusFromSwitcher = (tab: WorkspaceTab) => {
    captureSnapshotBeforeMutation();
    closeAllMenus();
    onFocusTab(tab);
  };

  const handleCloseFromSwitcher = (tab: WorkspaceTab) => {
    captureSnapshotBeforeMutation();
    clearStageFanTimer();
    onCloseTab(tab);
  };

  return (
    <div className="flex-1 min-w-0 h-full flex items-stretch">
      <div
        ref={stripRef}
        id="host-clusters-strip"
        data-testid="host-clusters-strip"
        className="min-w-0 max-w-max h-full flex items-stretch gap-1.5 overflow-x-auto no-scrollbar"
      >
        {clusters.map((cluster) => (
          <HostClusterChip
            key={cluster.hostId}
            cluster={cluster}
            isStageOpen={stageFanHostId === cluster.hostId}
            isDragging={draggingHostId === cluster.hostId}
            closingTabIds={closingTabIds}
            editingTabId={editingTabId}
            editingTabTitle={editingTabTitle}
            editInputRef={editInputRef}
            onChangeEditingTitle={onChangeEditingTitle}
            onCommitRename={onCommitRename}
            onCancelRename={onCancelRename}
            onStartRename={onStartRename}
            onToggleHostMenu={handleToggleHostMenu}
            onFocusTab={handleFocusFromCluster}
            onCloseTab={handleCloseFromSwitcher}
            onContextMenuTab={onContextMenuTab}
            onBeginDrag={beginHostClusterDrag}
            onHostMouseEnter={(hostId) => {
              if (stageFanHostId === hostId) {
                clearStageFanTimer();
              }
            }}
            onHostMouseLeave={(e, hostId) => {
              if (stageFanHostId !== hostId) return;
              const rt = e.relatedTarget;
              const popEl = document.getElementById("stage-fan-popover");
              if (rt instanceof Node && popEl && popEl.contains(rt)) {
                return;
              }
              scheduleStageFanAutoClose(hostId);
            }}
          />
        ))}
      </div>

      <div
        className={`shrink-0 flex items-center py-1.5 ${
          clusters.length > 0 ? "ml-1.5" : ""
        }`}
      >
        <ShellTooltip label="New tab" placement="bottom">
          <button
            ref={plusBtnRef}
            type="button"
            data-testid="open-launcher-btn"
            aria-label="New tab"
            aria-expanded={launcherOpen}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              clearStageFanTimer();
              setStageFanHostId(null);
              setLauncherOpen((prev) => !prev);
            }}
            className="shrink-0 w-7 h-7 inline-flex items-center justify-center rounded-md text-gray-400 hover:text-white hover:bg-gray-800 transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
        </ShellTooltip>
      </div>

      <HostSwitcherPopover
        cluster={activeStageCluster}
        activeTabId={activeTabId}
        position={stagePos}
        closingTabIds={closingTabIds}
        onFocusTab={handleFocusFromSwitcher}
        onCloseTab={handleCloseFromSwitcher}
        onMouseEnter={clearStageFanTimer}
        onMouseLeave={(e) => {
          if (!stageFanHostId) return;
          const rt = e.relatedTarget;
          const anchor = stripRef.current?.querySelector<HTMLElement>(
            `[data-stage-anchor="${stageFanHostId}"]`
          );
          if (rt instanceof Node && anchor && anchor.contains(rt)) {
            return;
          }
          scheduleStageFanAutoClose(stageFanHostId);
        }}
      />

      <NewTabLauncherPopover
        isOpen={launcherOpen}
        options={launcherOptions}
        pivotHosts={pivotHosts}
        hostShells={hostShells}
        pivots={pivots}
        openShellIds={openShellIds}
        position={launcherPos}
        onClose={() => setLauncherOpen(false)}
        onSelectBeacon={(option) => {
          captureSnapshotBeforeMutation();
          onSelectLauncherBeacon(option);
        }}
        onSelectPty={(option) => {
          captureSnapshotBeforeMutation();
          onSelectLauncherPty?.(option);
        }}
        onSelectPivotHost={(host) => {
          onSelectLauncherPivotHost?.(host);
        }}
        onCreateNetworkHost={(draft) => {
          onCreateNetworkHost?.(draft);
        }}
      />
    </div>
  );
};

export default HostClusterBar;
