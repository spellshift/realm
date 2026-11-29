import React from "react";
import { ChevronRight, X } from "lucide-react";
import {
  getTabDisplayLabel,
  HostClusterGroup,
  WorkspaceTab,
} from "../utils/workspaceClusterUtils";
import HostPlatformIcon from "./HostPlatformIcon";
import SessionTabIcon from "./SessionTabIcon";
import ShellTooltip from "./ShellTooltip";

export interface HostClusterChipProps {
  cluster: HostClusterGroup;
  isStageOpen: boolean;
  isDragging?: boolean;
  closingTabIds?: string[];
  editingTabId: string | null;
  editingTabTitle: string;
  editInputRef?: React.RefObject<HTMLInputElement>;
  onChangeEditingTitle?: (value: string) => void;
  onCommitRename?: (tabId: string, title: string) => void;
  onCancelRename?: () => void;
  onStartRename?: (tab: WorkspaceTab) => void;
  onToggleHostMenu: (hostId: string) => void;
  onFocusTab: (tab: WorkspaceTab) => void;
  onCloseTab: (tab: WorkspaceTab) => void;
  onContextMenuTab?: (e: React.MouseEvent, tab: WorkspaceTab) => void;
  onBeginDrag: (e: React.MouseEvent<HTMLElement>, el: HTMLElement, hostId: string) => void;
  onHostMouseEnter?: (hostId: string) => void;
  onHostMouseLeave?: (e: React.MouseEvent, hostId: string) => void;
}

const HostClusterChip: React.FC<HostClusterChipProps> = ({
  cluster,
  isStageOpen,
  isDragging = false,
  closingTabIds = [],
  editingTabId,
  editingTabTitle,
  editInputRef,
  onChangeEditingTitle,
  onCommitRename,
  onCancelRename,
  onStartRename,
  onToggleHostMenu,
  onFocusTab,
  onCloseTab,
  onContextMenuTab,
  onBeginDrag,
  onHostMouseEnter,
  onHostMouseLeave,
}) => {
  const { hostId, hostName, platform, privileged, tabs, displayedTab, isActiveCluster } = cluster;
  const tabCount = tabs.length;
  const showStack = tabCount >= 2;
  const stackMarginClass = showStack ? (tabCount >= 3 ? "mr-1.5" : "mr-1") : "";

  const chipBgClass = isStageOpen ? "bg-[#161924]" : "bg-[#0f131c]";

  const chipBorderClass = isDragging
    ? "border-[#a855f7] shadow-[0_12px_28px_rgba(0,0,0,0.6),0_0_0_1px_rgba(168,85,247,0.45)]"
    : isStageOpen
    ? "border-[#374151] bg-[#161924] text-gray-100"
    : isActiveCluster
    ? "border-[#252d3d] bg-[#0f131c] text-white"
    : "border-[#252d3d] bg-[#0f131c] text-gray-300 hover:border-[#374151]";

  const displayedLabel = getTabDisplayLabel(displayedTab);
  const isEditingDisplayed = editingTabId === displayedTab.id;
  const isClosingDisplayed = closingTabIds.includes(displayedTab.id);

  return (
    <div
      data-host-group={hostId}
      data-stage-anchor={hostId}
      data-active-cluster={isActiveCluster ? "true" : undefined}
      onDragStart={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        if (isEditingDisplayed) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest("input")) return;
        onBeginDrag(e, e.currentTarget, hostId);
      }}
      onMouseEnter={() => onHostMouseEnter?.(hostId)}
      onMouseLeave={(e) => onHostMouseLeave?.(e, hostId)}
      className={`host-cluster-item cluster-expanded whitespace-nowrap relative shrink-0 inline-flex items-center py-1.5 select-none ${stackMarginClass}`}
    >
      <div className="relative inline-flex items-center">
        {showStack && tabCount >= 3 && (
          <div
            aria-hidden="true"
            data-testid={`cluster-stack-outer-${hostId}`}
            className={`pointer-events-none absolute inset-y-[4px] left-2 -right-1.5 rounded-md border ${
              isStageOpen ? "border-[#2a3346] bg-[#0b0e16]" : "border-[#1f2636] bg-[#0a0d14]"
            }`}
          />
        )}
        {showStack && tabCount >= 2 && (
          <div
            aria-hidden="true"
            data-testid={`cluster-stack-inner-${hostId}`}
            className={`pointer-events-none absolute inset-y-[2px] left-1 -right-[3px] rounded-md border ${
              isStageOpen ? "border-[#323c52] bg-[#111520]" : "border-[#252d3d] bg-[#0d111a]"
            }`}
          />
        )}

        <div
          className={`cluster-chip-face relative z-10 inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 transition-colors ${chipBorderClass} ${
            isDragging ? chipBgClass : ""
          }`}
        >
          <ShellTooltip label={`${hostName} — Switch sessions`} placement="bottom">
            <button
              type="button"
              data-testid={`host-cluster-toggle-${hostId}`}
              aria-expanded={isStageOpen}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onToggleHostMenu(hostId)}
              className={`host-toggle-btn cursor-grab active:cursor-grabbing shrink-0 inline-flex items-center gap-1.5 py-0.5 rounded text-xs font-semibold transition-colors ${
                isActiveCluster
                  ? "text-white hover:text-gray-200"
                  : isStageOpen
                  ? "text-gray-100 hover:text-white"
                  : "text-gray-300 hover:text-white"
              }`}
            >
              <ChevronRight
                className={`w-3 h-3 shrink-0 transition-transform ${
                  isStageOpen
                    ? "rotate-90 text-gray-200"
                    : isActiveCluster
                    ? "text-gray-300"
                    : "text-gray-500"
                }`}
              />
              <HostPlatformIcon
                platform={platform}
                privileged={privileged}
                badgeBgClass={chipBgClass}
              />
              <span className="max-w-[140px] truncate">{hostName}</span>
            </button>
          </ShellTooltip>

          <span
            aria-hidden="true"
            className={`shrink-0 text-xs select-none ${
              isActiveCluster ? "text-gray-500" : "text-gray-600"
            }`}
          >
            /
          </span>

          {isEditingDisplayed ? (
            <input
              ref={editInputRef}
              type="text"
              data-testid="inline-rename-tab-input"
              aria-label={`Rename ${displayedLabel} tab`}
              value={editingTabTitle}
              onChange={(e) => onChangeEditingTitle?.(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  onCommitRename?.(displayedTab.id, editingTabTitle);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onCancelRename?.();
                }
              }}
              onBlur={() => onCommitRename?.(displayedTab.id, editingTabTitle)}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              className="bg-[#12151c] text-white text-xs px-1.5 py-0.5 rounded border border-purple-500 focus:outline-none focus:ring-1 focus:ring-purple-500 min-w-[70px] max-w-[140px]"
            />
          ) : (
            <ShellTooltip
              label={`Quick switch to ${displayedTab.hostName} · ${displayedLabel}${
                displayedTab.principal ? ` (${displayedTab.principal})` : ""
              }${displayedTab.offline || displayedTab.closedAt ? " — Offline / closed" : ""}`}
              placement="bottom"
            >
              <button
                type="button"
                data-tab-id={displayedTab.id}
                data-testid={`cluster-tab-${displayedTab.id}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onFocusTab(displayedTab)}
                onContextMenu={(e) => {
                  if (onContextMenuTab) {
                    e.preventDefault();
                    e.stopPropagation();
                    onContextMenuTab(e, displayedTab);
                  }
                }}
                onDoubleClick={() => onStartRename?.(displayedTab)}
                className={`tab-pill shrink-0 inline-flex items-center gap-1.5 py-0.5 text-xs font-medium transition-colors ${
                  isActiveCluster
                    ? "text-gray-100 hover:text-white"
                    : isStageOpen
                    ? "text-gray-200 hover:text-white"
                    : "text-gray-400 hover:text-gray-200"
                }`}
              >
                <SessionTabIcon
                  kind={displayedTab.kind}
                  isActive={isActiveCluster}
                  isOffline={Boolean(displayedTab.offline || displayedTab.closedAt)}
                />
                <span
                  className={`max-w-[150px] truncate ${
                    displayedTab.offline || displayedTab.closedAt ? "line-through text-gray-500" : ""
                  }`}
                >
                  {displayedLabel}
                </span>
              </button>
            </ShellTooltip>
          )}

          {!isEditingDisplayed && (
            <ShellTooltip label={`Close ${displayedLabel}`} placement="bottom">
              <span className="ml-0.5 inline-flex shrink-0">
                <button
                  type="button"
                  data-testid={`cluster-close-tab-${displayedTab.id}`}
                  aria-label={`Close ${displayedLabel}`}
                  disabled={isClosingDisplayed}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(displayedTab);
                  }}
                  className={`shrink-0 w-4 h-4 inline-flex items-center justify-center rounded text-gray-500 hover:text-red-300 hover:bg-red-950/50 transition-colors ${
                    isClosingDisplayed ? "opacity-50 cursor-not-allowed" : ""
                  }`}
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            </ShellTooltip>
          )}
        </div>
      </div>

      {isActiveCluster && (
        <span
          aria-hidden="true"
          data-testid={`cluster-active-bar-${hostId}`}
          className="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] bg-purple-400 rounded-t-full z-20"
        />
      )}
    </div>
  );
};

export default HostClusterChip;
