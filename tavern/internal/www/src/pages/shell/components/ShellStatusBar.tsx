import React, { useCallback, useState } from "react";
import { useToast } from "@chakra-ui/react";
import { ConnectionStatus } from "../../../lib/browser-adapter";
import {
  WifiOff,
  RefreshCw,
  Code2,
  NotebookPen,
  Settings,
  Shell,
  Unplug,
  X,
} from "lucide-react";
import NotificationBell from "../../../components/notifications/NotificationBell";
import { copyTextToClipboard } from "../hooks/shellUtils";
import { ShellTaskItem } from "../hooks/useShellData";
import { CallbackStats, computeCallbackStats } from "../hooks/useCallbackTimer";
import ShellTooltip from "./ShellTooltip";

export interface StatusBarTabContext {
  kind: "shell" | "pty" | "pivot";
  hostName: string;
  beaconName: string;
  principal?: string;
  target?: string;
  transport?: string;
}

const StatusBarTabContextBadge: React.FC<{ context?: StatusBarTabContext | null }> = ({
  context,
}) => {
  const toast = useToast();

  const handleCopy = useCallback(
    (value?: string) => {
      if (!value) return;
      copyTextToClipboard(value);
      toast({
        title: "Copied to clipboard",
        status: "success",
        duration: 2000,
        isClosable: true,
      });
    },
    [toast]
  );

  if (!context) return null;

  let protocolLabel = context.transport || "Eldritch";
  let badgeClass = "bg-purple-500/15 text-purple-300 border-purple-500/30";

  if (context.kind === "pty") {
    protocolLabel = "PTY";
    badgeClass = "bg-cyan-500/15 text-cyan-300 border-cyan-500/30";
  } else if (context.kind === "pivot") {
    protocolLabel = "SSH";
    badgeClass = "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  }

  return (
    <div
      data-testid="status-bar-tab-context"
      className="hidden md:inline-flex items-center gap-1 ml-1.5 pl-2 border-l border-gray-800 text-[11px] text-gray-300 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <ShellTooltip label={`Copy ${protocolLabel}`} placement="top">
        <button
          type="button"
          onClick={() => handleCopy(protocolLabel)}
          className={`shrink-0 whitespace-nowrap px-1.5 py-0.5 rounded border text-[10px] font-semibold leading-none hover:brightness-125 transition-all cursor-pointer ${badgeClass}`}
        >
          {protocolLabel}
        </button>
      </ShellTooltip>
      <ShellTooltip label={`Copy ${context.hostName}`} placement="top">
        <button
          type="button"
          onClick={() => handleCopy(context.hostName)}
          className="shrink-0 whitespace-nowrap px-1 py-0.5 rounded text-gray-200 font-medium hover:bg-gray-800 hover:text-white transition-colors cursor-pointer"
        >
          {context.hostName}
        </button>
      </ShellTooltip>
      <span className="shrink-0 text-gray-600 select-none">/</span>
      <ShellTooltip label={`Copy ${context.beaconName}`} placement="top">
        <button
          type="button"
          onClick={() => handleCopy(context.beaconName)}
          className="shrink-0 whitespace-nowrap px-1 py-0.5 rounded text-gray-400 hover:bg-gray-800 hover:text-white transition-colors cursor-pointer"
        >
          {context.beaconName}
        </button>
      </ShellTooltip>
      {context.principal && (
        <ShellTooltip label={`Copy ${context.principal}`} placement="top">
          <button
            type="button"
            onClick={() => handleCopy(context.principal)}
            className="shrink-0 whitespace-nowrap px-1 py-0.5 rounded text-gray-400 hover:bg-gray-800 hover:text-white transition-colors cursor-pointer"
          >
            ({context.principal})
          </button>
        </ShellTooltip>
      )}
      {context.kind === "pivot" && context.target && (
        <ShellTooltip label={`Copy ${context.target}`} placement="top">
          <button
            type="button"
            onClick={() => handleCopy(context.target)}
            className="shrink-0 whitespace-nowrap px-1 py-0.5 rounded text-emerald-300 font-mono hover:bg-gray-800 hover:text-emerald-200 transition-colors cursor-pointer"
          >
            -&gt; {context.target}
          </button>
        </ShellTooltip>
      )}
    </div>
  );
};

interface ShellStatusBarProps {
  portalId: number | null;
  timeUntilCallback: string;
  isMissedCallback: boolean;
  callbackStats?: CallbackStats;
  callbackInterval?: number | null;
  connectionStatus: ConnectionStatus;
  connectionMessage?: string;
  isConnecting?: boolean;
  closedAt?: string | null;
  activeTabContext?: StatusBarTabContext | null;
  queuedCount?: number;
  runningCount?: number;
  queuedTasks?: ShellTaskItem[];
  runningTasks?: ShellTaskItem[];
  queueTourOpen?: boolean;
  sessionSettingsOpen?: boolean;
  onToggleSessionSettings?: () => void;
  composerOpen?: boolean;
  onToggleComposer?: () => void;
  scratchpadOpen?: boolean;
  onToggleScratchpad?: () => void;
  onNewPortal?: () => void;
  onClosePortal?: () => void;
  onOpenQueue?: () => void;
  onReconnect?: () => void;
}

const StatusIconWithPopover = ({
  icon,
  message,
  onClick,
}: {
  icon: React.ReactNode;
  message?: string;
  onClick?: () => void;
}) => {
  const [showPopover, setShowPopover] = useState(false);

  return (
    <div
      className={`relative flex items-center ${onClick ? "cursor-pointer" : ""}`}
      onMouseEnter={() => setShowPopover(true)}
      onMouseLeave={() => setShowPopover(false)}
      onClick={onClick}
    >
      {icon}
      {showPopover && message && (
        <div className="absolute bottom-full right-0 mb-2 w-64 p-2 bg-gray-900 border border-gray-700 rounded-md shadow-lg text-xs text-gray-200 z-50 break-words pointer-events-none">
          {message}
        </div>
      )}
    </div>
  );
};

const PortalStatusButton: React.FC<{
  portalId: number | null;
  onSetDialogMode: (mode: "open" | "close") => void;
}> = ({ portalId, onSetDialogMode }) => {
  if (portalId) {
    return (
      <button
        type="button"
        data-tour="shell-non-interactive"
        data-testid="status-bar-portal-active-button"
        onClick={() => onSetDialogMode("close")}
        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md hover:bg-gray-800 text-green-400 font-semibold transition-colors cursor-pointer"
      >
        <span className="w-2 h-2 rounded-full bg-green-400 animate-pulse"></span>
        <span>Portal Active</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      data-tour="shell-non-interactive"
      data-testid="status-bar-async-button"
      onClick={() => onSetDialogMode("open")}
      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md hover:bg-gray-800 transition-colors cursor-pointer"
    >
      <span className="w-2 h-2 rounded-full bg-yellow-500"></span>
      <span className="text-yellow-500">async</span>
    </button>
  );
};

const PortalActionDialog: React.FC<{
  mode: "open" | "close" | null;
  onCancel: () => void;
  onConfirmOpen?: () => void;
  onConfirmClose?: () => void;
}> = ({ mode, onCancel, onConfirmOpen, onConfirmClose }) => {
  if (!mode) {
    return null;
  }

  const isClose = mode === "close";

  const handleConfirm = () => {
    if (isClose) {
      onConfirmClose?.();
    } else {
      onConfirmOpen?.();
    }
    onCancel();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isClose ? "Close Portal" : "Open Portal"}
        data-testid={isClose ? "close-portal-dialog" : "open-portal-dialog"}
        className="w-full max-w-md rounded-lg bg-gray-900 border border-gray-700 shadow-2xl p-4 text-xs text-gray-200 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-800 pb-2.5">
          <div className="flex items-center gap-2 font-semibold text-sm text-white">
            {isClose ? (
              <Unplug className="w-4 h-4 text-red-400" />
            ) : (
              <Shell className="w-4 h-4 text-purple-400" />
            )}
            <span>{isClose ? "Close Portal" : "Open Portal"}</span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close dialog"
            className="text-gray-400 hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-gray-300 leading-relaxed">
          {isClose
            ? "Are you sure you want to close the active portal? Warning: closing this portal will immediately terminate and close all associated pivots (including active SSH and PTY sessions)."
            : "Opens an interactive portal on this beacon, which works similar to a SOCKS5 proxy. This establishes a real-time stream between the agent and server for low-latency execution, interactive PTY, or pivoting operations."}
        </p>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded-md font-semibold text-gray-300 hover:bg-gray-800 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className={`px-3.5 py-1.5 rounded-md font-semibold text-white transition-colors ${
              isClose
                ? "bg-red-600 hover:bg-red-500"
                : "bg-purple-600 hover:bg-purple-500"
            }`}
          >
            {isClose ? "Close Portal" : "Open Portal"}
          </button>
        </div>
      </div>
    </div>
  );
};

const CallbackStatsPopover: React.FC<{
  stats: CallbackStats;
  timeUntilCallback: string;
  isMissedCallback: boolean;
}> = ({ stats, timeUntilCallback, isMissedCallback }) => {
  const statusLabel = isMissedCallback ? "Delayed" : "On Schedule";
  const statusBadgeClass = isMissedCallback
    ? "bg-red-500/15 text-red-400 border-red-500/30"
    : "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
  const barColorClass =
    stats.onTimePercentage >= 90
      ? "bg-emerald-500"
      : stats.onTimePercentage >= 70
      ? "bg-amber-500"
      : "bg-red-500";
  const expectedTotal = stats.expectedCount ?? stats.sampleCount;

  return (
    <div
      data-testid="status-bar-callback-popover"
      role="tooltip"
      aria-label="Callback statistics"
      className="absolute bottom-full right-0 mb-2 w-64 p-2.5 bg-gray-900 border border-gray-700 rounded-lg shadow-xl text-xs text-gray-200 z-50 space-y-2 pointer-events-none"
    >
      <div className="flex items-center justify-between border-b border-gray-800 pb-1.5">
        <span className="font-semibold text-white">Callback Stats</span>
        <span
          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${statusBadgeClass}`}
        >
          {statusLabel}
        </span>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-gray-400">Callback Interval</span>
          <span
            data-testid="callback-stats-interval"
            className="font-mono font-semibold text-gray-100"
          >
            {stats.formattedInterval}
          </span>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-gray-400">On-Time (Past 100)</span>
          <span
            data-testid="callback-stats-ontime"
            className="font-mono font-semibold text-gray-100"
          >
            {stats.onTimeCount} / {expectedTotal} ({stats.onTimePercentage}%)
          </span>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-gray-400">Missed Callbacks</span>
          <span
            data-testid="callback-stats-missed"
            className={`font-mono font-semibold ${
              stats.missedCount > 0 ? "text-red-400" : "text-gray-100"
            }`}
          >
            {stats.missedCount}
          </span>
        </div>

        <div className="w-full h-1.5 rounded-full bg-gray-800 overflow-hidden border border-gray-700">
          <div
            className={`h-full transition-all ${barColorClass}`}
            style={{ width: `${Math.min(100, Math.max(0, stats.onTimePercentage))}%` }}
          />
        </div>

        <div className="flex items-center justify-between text-xs text-gray-400 pt-0.5">
          <span>Next Check-in</span>
          <span className={isMissedCallback ? "text-red-400 font-semibold" : "text-gray-300"}>
            {timeUntilCallback}
          </span>
        </div>

        {stats.avgLatencyMs !== null && (
          <div className="flex items-center justify-between text-xs text-gray-400">
            <span>Avg Drift</span>
            <span className="font-mono text-gray-300">{stats.avgLatencyMs}ms</span>
          </div>
        )}
      </div>
    </div>
  );
};

const ShellStatusBar: React.FC<ShellStatusBarProps> = ({
  portalId,
  timeUntilCallback,
  isMissedCallback,
  callbackStats,
  callbackInterval,
  connectionStatus,
  connectionMessage,
  isConnecting = false,
  closedAt,
  activeTabContext,
  sessionSettingsOpen = false,
  onToggleSessionSettings,
  composerOpen = false,
  onToggleComposer,
  scratchpadOpen = false,
  onToggleScratchpad,
  onNewPortal,
  onClosePortal,
  onReconnect,
}) => {
  const [callbackHovered, setCallbackHovered] = useState(false);
  const [portalDialogMode, setPortalDialogMode] = useState<"open" | "close" | null>(null);

  const effectiveCallbackStats =
    callbackStats ?? computeCallbackStats(null, callbackInterval);

  const getConnectionStatusIcon = () => {
    if (isConnecting || connectionStatus === "connected") {
      return null;
    }
    if (connectionStatus === "disconnected") {
      return (
        <StatusIconWithPopover
          icon={<WifiOff className="w-4 h-4 text-red-500" />}
          message={connectionMessage || "Disconnected (click to reconnect)"}
          onClick={onReconnect}
        />
      );
    }
    if (connectionStatus === "reconnecting") {
      return (
        <StatusIconWithPopover
          icon={<RefreshCw className="w-4 h-4 text-yellow-500 animate-spin" />}
          message={connectionMessage || "Reconnecting... (click to retry now)"}
          onClick={onReconnect}
        />
      );
    }
    return null;
  };

  const connectionStatusIcon = getConnectionStatusIcon();

  return (
    <>
      <div
        data-tour="shell-status-bar"
        className="relative z-30 bg-gray-900 px-3 py-1 border-t border-gray-800 text-xs text-gray-400 flex justify-between items-center select-none"
      >
        {/* Left side: Notification Bell, Session Settings, Composer, Scratchpad */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <NotificationBell
            placement="top-start"
            buttonClassName="relative inline-flex items-center justify-center p-1 rounded-md transition-colors text-gray-400 hover:text-white hover:bg-gray-800"
            iconClassName="w-4 h-4"
          />

          <ShellTooltip label="Session settings (RC)" placement="top">
            <button
              type="button"
              data-tour="shell-session-settings-toggle"
              data-testid="session-settings-toggle"
              aria-label="Session settings"
              aria-expanded={sessionSettingsOpen}
              onClick={onToggleSessionSettings}
              className={`inline-flex items-center justify-center p-1 rounded-md transition-colors ${
                sessionSettingsOpen
                  ? "text-white bg-purple-600"
                  : "text-gray-400 hover:text-white hover:bg-gray-800"
              }`}
            >
              <Settings className="w-4 h-4" />
            </button>
          </ShellTooltip>

          {onToggleComposer && (
            <ShellTooltip label="Eldritch Composer" placement="top">
              <button
                type="button"
                data-tour="shell-composer-toggle"
                data-testid="status-bar-composer-toggle"
                aria-label="Toggle multi-line composer"
                aria-expanded={composerOpen}
                onClick={onToggleComposer}
                className={`inline-flex items-center justify-center p-1 rounded-md transition-colors ${
                  composerOpen
                    ? "text-white bg-purple-600"
                    : "text-gray-400 hover:text-white hover:bg-gray-800"
                }`}
              >
                <Code2 className="w-4 h-4" />
              </button>
            </ShellTooltip>
          )}

          <ShellTooltip label="Scratchpad" placement="top">
            <button
              type="button"
              data-tour="shell-scratchpad-toggle"
              data-testid="status-bar-scratchpad-toggle"
              aria-label="Toggle scratchpad"
              aria-expanded={scratchpadOpen}
              onClick={onToggleScratchpad}
              className={`inline-flex items-center justify-center p-1 rounded-md transition-colors ${
                scratchpadOpen
                  ? "text-white bg-purple-600"
                  : "text-gray-400 hover:text-white hover:bg-gray-800"
              }`}
            >
              <NotebookPen className="w-4 h-4" />
            </button>
          </ShellTooltip>

          <StatusBarTabContextBadge context={activeTabContext} />

          {closedAt && (
            <span className="flex items-center gap-2 text-red-400 font-semibold ml-1">
              <span className="w-2 h-2 rounded-full bg-red-500"></span>
              <span>
                Terminated:{" "}
                {new Date(closedAt).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </span>
            </span>
          )}
        </div>

        {/* Right side: 1) Reconnect status icon, 2) Async (or Portal Active), 3) Next countdown */}
        <div data-testid="status-bar-right-group" className="flex items-center gap-2 shrink-0">
          {connectionStatusIcon && (
            <div data-testid="status-bar-reconnect-indicator" className="flex items-center">
              {connectionStatusIcon}
            </div>
          )}

          {!closedAt && (
            <PortalStatusButton
              portalId={portalId}
              onSetDialogMode={setPortalDialogMode}
            />
          )}

          {!closedAt && !portalId && timeUntilCallback && (
            <div
              data-tour="shell-next-callback"
              data-testid="status-bar-next-callback"
              className="relative inline-grid place-items-center min-w-[7rem] px-2 py-0.5 rounded-md hover:bg-gray-800 transition-colors cursor-default whitespace-nowrap after:content-['Missing_10min_ago'] after:col-start-1 after:row-start-1 after:invisible after:pointer-events-none after:select-none"
              onMouseEnter={() => setCallbackHovered(true)}
              onMouseLeave={() => setCallbackHovered(false)}
            >
              <span
                className={`col-start-1 row-start-1 ${
                  isMissedCallback ? "text-red-500 font-bold" : "text-gray-300"
                }`}
              >
                {timeUntilCallback}
              </span>
              {callbackHovered && (
                <CallbackStatsPopover
                  stats={effectiveCallbackStats}
                  timeUntilCallback={timeUntilCallback}
                  isMissedCallback={isMissedCallback}
                />
              )}
            </div>
          )}
        </div>
      </div>

      <PortalActionDialog
        mode={portalDialogMode}
        onCancel={() => setPortalDialogMode(null)}
        onConfirmOpen={onNewPortal}
        onConfirmClose={onClosePortal}
      />
    </>
  );
};

export default ShellStatusBar;
