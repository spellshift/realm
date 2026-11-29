import React from "react";
import { X } from "lucide-react";
import {
  getTabDisplayLabel,
  getTabSwitcherSecondaryLabel,
  HostClusterGroup,
  isWorkspaceTabPrivileged,
  WorkspaceTab,
} from "../utils/workspaceClusterUtils";
import SessionTabIcon from "./SessionTabIcon";

export interface HostSwitcherPopoverProps {
  cluster: HostClusterGroup | null;
  activeTabId: string | null;
  position: { left: number; top: number };
  closingTabIds?: string[];
  onFocusTab: (tab: WorkspaceTab) => void;
  onCloseTab: (tab: WorkspaceTab) => void;
  onMouseEnter: () => void;
  onMouseLeave: (e: React.MouseEvent) => void;
}

const HostSwitcherPopover: React.FC<HostSwitcherPopoverProps> = ({
  cluster,
  activeTabId,
  position,
  closingTabIds = [],
  onFocusTab,
  onCloseTab,
  onMouseEnter,
  onMouseLeave,
}) => {
  if (!cluster || cluster.tabs.length === 0) {
    return null;
  }

  return (
    <div
      id="stage-fan-popover"
      data-testid={`host-switcher-popover-${cluster.hostId}`}
      role="menu"
      aria-label={`Sessions on ${cluster.hostName}`}
      style={{ left: position.left, top: position.top }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="fixed z-40 pt-2 w-[274px] select-none"
    >
      <div className="flex flex-col gap-1.5">
        {cluster.tabs.map((tab, idx) => {
          const isActive = tab.id === activeTabId;
          const isClosedOrOffline = Boolean(tab.offline || tab.closedAt);
          const isClosing = closingTabIds.includes(tab.id);
          const isPrivileged = isWorkspaceTabPrivileged(tab);
          const primaryLabel = getTabDisplayLabel(tab);
          const secondaryLabel = getTabSwitcherSecondaryLabel(tab);
          const cascadeOffset = Math.min(idx * 7, 21);

          return (
            <div
              key={tab.id}
              style={{
                marginLeft: `${cascadeOffset}px`,
                width: `calc(100% - ${cascadeOffset}px)`,
              }}
              className={`stage-fan-card group flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 rounded-lg border backdrop-blur-md transition-all ${
                isActive
                  ? "bg-[#1a1528]/95 border-[#a855f7]/70 text-white shadow-[0_10px_24px_rgba(0,0,0,0.55),0_0_0_1px_rgba(168,85,247,0.22)]"
                  : "bg-[#121622]/92 border-[#2a3245] text-gray-200 hover:bg-[#192032]/95 hover:border-[#a855f7]/50 hover:translate-x-0.5 shadow-[0_8px_18px_rgba(0,0,0,0.45)]"
              }`}
            >
              <button
                type="button"
                data-stage-tab-id={tab.id}
                data-testid={`switcher-focus-tab-${tab.id}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onFocusTab(tab)}
                className="stage-fan-focus-btn flex-1 min-w-0 flex items-center justify-between gap-2 text-left py-0.5"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <SessionTabIcon
                    kind={tab.kind}
                    isActive={isActive}
                    isOffline={isClosedOrOffline}
                    privileged={isPrivileged}
                    badgeBgClass={isActive ? "bg-[#1a1528]" : "bg-[#121622]"}
                  />
                  <div className="min-w-0">
                    <div
                      className={`text-xs font-medium truncate ${
                        isClosedOrOffline
                          ? "line-through text-gray-500"
                          : isActive
                          ? "text-white"
                          : "text-gray-100"
                      }`}
                    >
                      {primaryLabel}
                    </div>
                    {secondaryLabel && (
                      <div className="text-[11px] text-gray-400 truncate font-mono">
                        {secondaryLabel}
                      </div>
                    )}
                  </div>
                </div>
                <span
                  className={`shrink-0 text-[10px] font-medium ${
                    isActive
                      ? "text-[#c084fc]"
                      : "text-gray-500 opacity-0 group-hover:opacity-100 transition-opacity"
                  }`}
                >
                  {isActive ? "Focused" : ""}
                </span>
              </button>

              <button
                type="button"
                data-stage-close-tab={tab.id}
                data-testid={`switcher-close-tab-${tab.id}`}
                title="Close session"
                aria-label={`Close ${primaryLabel}`}
                disabled={isClosing}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab);
                }}
                className={`stage-fan-close-btn shrink-0 w-6 h-6 inline-flex items-center justify-center rounded-md text-gray-500 hover:text-red-300 hover:bg-red-950/50 transition-colors ${
                  isClosing ? "opacity-50 cursor-not-allowed" : ""
                }`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default HostSwitcherPopover;
