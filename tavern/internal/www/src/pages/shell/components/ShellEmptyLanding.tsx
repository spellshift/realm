import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  Compass,
  Keyboard,
  Loader2,
  Network,
  Search,
  Server,
  Terminal,
} from "lucide-react";
import { Link } from "react-router-dom";
import HostPlatformIcon from "./HostPlatformIcon";
import SessionTabIcon from "./SessionTabIcon";
import { LauncherBeaconOption } from "../utils/workspaceClusterUtils";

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

export interface ShellEmptyLandingProps {
  launcherOptions: LauncherBeaconOption[];
  openServerShells: LandingServerShell[];
  openServerPivots: LandingServerPivot[];
  loading?: boolean;
  launchingBeaconId?: string | null;
  onSelectLauncherBeacon: (option: LauncherBeaconOption) => void;
  onResumeServerShell: (shellId: string) => void;
  onResumeServerPivot: (pivotId: string, shellId: string) => void;
  onOpenAccessDrawer: () => void;
}

const BeaconLaunchRow: React.FC<{
  option: LauncherBeaconOption;
  isLaunching: boolean;
  onSelect: (option: LauncherBeaconOption) => void;
}> = ({ option, isLaunching, onSelect }) => {
  const actionLabel = option.existingShellId ? "Open Shell" : "New Shell";
  const badgeClass = option.existingShellId
    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
    : "bg-purple-500/15 text-purple-300 border-purple-500/30";

  return (
    <button
      type="button"
      data-testid={`landing-beacon-${option.beaconId}`}
      disabled={isLaunching}
      onClick={() => onSelect(option)}
      className="w-full text-left px-3 py-2.5 rounded-lg bg-gray-900/70 hover:bg-gray-800/90 border border-gray-800 hover:border-purple-500/40 transition-all flex items-center justify-between gap-3 group disabled:opacity-60"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-8 h-8 rounded-md bg-gray-950 border border-gray-800 flex items-center justify-center shrink-0">
          <HostPlatformIcon
            platform={option.platform}
            privileged={option.privileged}
            badgeBgClass="bg-gray-950"
            className="w-4 h-4"
          />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-gray-100 truncate">
              {option.hostName}
            </span>
            {option.hostIp && (
              <span className="text-[11px] font-mono text-gray-500 truncate">
                {option.hostIp}
              </span>
            )}
            <span
              className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
                option.offline ? "bg-gray-500" : "bg-emerald-400"
              }`}
              title={option.offline ? "Offline" : "Online"}
            />
          </div>
          <div className="text-xs text-gray-400 flex items-center gap-1.5 truncate mt-0.5">
            <span className="text-gray-300 truncate">{option.beaconName}</span>
            {option.principal && (
              <>
                <span className="text-gray-600">/</span>
                <span className="font-mono text-gray-400 truncate">
                  {option.principal}
                </span>
              </>
            )}
            <span className="text-gray-600">·</span>
            <span className="text-[11px] uppercase tracking-wide text-gray-500">
              {option.transport}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {isLaunching ? (
          <Loader2 className="w-4 h-4 text-purple-400 animate-spin" />
        ) : (
          <>
            <span
              className={`px-2 py-0.5 rounded-md border text-[11px] font-medium ${badgeClass}`}
            >
              {actionLabel}
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-gray-500 group-hover:text-purple-300 group-hover:translate-x-0.5 transition-all" />
          </>
        )}
      </div>
    </button>
  );
};

const ServerShellRow: React.FC<{
  shell: LandingServerShell;
  onResume: (shellId: string) => void;
}> = ({ shell, onResume }) => {
  return (
    <button
      type="button"
      data-testid={`landing-resume-shell-${shell.id}`}
      onClick={() => onResume(shell.id)}
      className="w-full text-left px-3 py-2 rounded-lg bg-gray-900/50 hover:bg-gray-800/80 border border-gray-800/80 hover:border-gray-700 transition-colors flex items-center justify-between gap-2 group"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <SessionTabIcon kind="shell" isOffline={shell.offline} />
        <div className="min-w-0">
          <div className="text-xs font-semibold text-gray-200 truncate">
            {shell.hostName}
            <span className="text-gray-500 font-normal"> · #{shell.id}</span>
          </div>
          <div className="text-[11px] text-gray-400 truncate">
            {shell.beaconName}
            {shell.principal ? ` (${shell.principal})` : ""}
          </div>
        </div>
      </div>
      <ArrowRight className="w-3.5 h-3.5 text-gray-500 group-hover:text-gray-200 shrink-0" />
    </button>
  );
};

const ServerPivotRow: React.FC<{
  pivot: LandingServerPivot;
  onResume: (pivotId: string, shellId: string) => void;
}> = ({ pivot, onResume }) => {
  const isPty = pivot.kind.toLowerCase() === "pty";
  return (
    <button
      type="button"
      data-testid={`landing-resume-pivot-${pivot.id}`}
      onClick={() => onResume(pivot.id, pivot.shellId)}
      className="w-full text-left px-3 py-2 rounded-lg bg-gray-900/50 hover:bg-gray-800/80 border border-gray-800/80 hover:border-gray-700 transition-colors flex items-center justify-between gap-2 group"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <SessionTabIcon kind={isPty ? "pty" : "pivot"} />
        <div className="min-w-0">
          <div className="text-xs font-semibold text-gray-200 truncate">
            {isPty ? "PTY Session" : pivot.destination || `Pivot #${pivot.id}`}
          </div>
          <div className="text-[11px] text-gray-400 truncate">
            {pivot.hostName} · {pivot.beaconName} (Shell #{pivot.shellId})
          </div>
        </div>
      </div>
      <ArrowRight className="w-3.5 h-3.5 text-gray-500 group-hover:text-gray-200 shrink-0" />
    </button>
  );
};

const ShellEmptyLanding: React.FC<ShellEmptyLandingProps> = ({
  launcherOptions,
  openServerShells,
  openServerPivots,
  loading = false,
  launchingBeaconId = null,
  onSelectLauncherBeacon,
  onResumeServerShell,
  onResumeServerPivot,
  onOpenAccessDrawer,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [showOffline, setShowOffline] = useState(false);

  const onlineCount = useMemo(
    () => launcherOptions.filter((opt) => !opt.offline).length,
    [launcherOptions]
  );

  const filteredBeacons = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return launcherOptions.filter((opt) => {
      if (!showOffline && opt.offline) {
        return false;
      }
      if (!query) return true;
      return (
        opt.hostName.toLowerCase().includes(query) ||
        opt.beaconName.toLowerCase().includes(query) ||
        (opt.hostIp || "").toLowerCase().includes(query) ||
        (opt.principal || "").toLowerCase().includes(query) ||
        opt.transport.toLowerCase().includes(query)
      );
    });
  }, [launcherOptions, searchQuery, showOffline]);

  const hasVisibleBeacons = filteredBeacons.length > 0;
  const hasActiveServerSessions =
    openServerShells.length > 0 || openServerPivots.length > 0;

  return (
    <div
      data-testid="shell-empty-landing"
      className="flex-1 overflow-y-auto bg-gray-950 text-gray-200 px-6 py-8 md:px-10 md:py-12"
    >
      <div className="max-w-5xl mx-auto space-y-8">
        {/* Welcome Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-gray-800/80 pb-6">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-purple-600/15 border border-purple-500/30 flex items-center justify-center shrink-0">
              <Terminal className="w-6 h-6 text-purple-400" />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-white tracking-tight">
                Shell Workspace
              </h1>
              <p className="text-sm text-gray-400 mt-0.5">
                Start a new shell on any beacon, resume an active session, or explore host pivots.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="landing-open-access-btn"
              onClick={onOpenAccessDrawer}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-gray-800 border border-gray-700 text-xs font-medium text-gray-200 transition-colors"
            >
              <Network className="w-3.5 h-3.5 text-purple-400" />
              <span>Open Access Graph</span>
            </button>
            <Link
              to="/hosts"
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-gray-800 border border-gray-700 text-xs font-medium text-gray-300 transition-colors"
            >
              <Server className="w-3.5 h-3.5 text-gray-400" />
              <span>All Hosts</span>
            </Link>
          </div>
        </div>

        {/* Two-column VS Code-style Welcome Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Launch New Session */}
          <div className="lg:col-span-7 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Compass className="w-4 h-4 text-purple-400" />
                <h2 className="text-sm font-semibold text-gray-100 uppercase tracking-wider">
                  Start Session
                </h2>
                <span className="text-xs text-gray-500">
                  ({onlineCount} online)
                </span>
              </div>

              {launcherOptions.some((opt) => opt.offline) && (
                <label className="inline-flex items-center gap-1.5 text-xs text-gray-400 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showOffline}
                    onChange={(e) => setShowOffline(e.target.checked)}
                    className="rounded border-gray-700 bg-gray-900 text-purple-600 focus:ring-purple-500"
                  />
                  <span>Show offline</span>
                </label>
              )}
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-gray-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-testid="landing-beacon-search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter beacons by host, IP, principal, or transport..."
                className="w-full pl-9 pr-3 py-2 rounded-lg bg-gray-900 border border-gray-800 text-sm text-gray-200 placeholder-gray-500 focus:outline-none focus:border-purple-500/60"
              />
            </div>

            {loading && launcherOptions.length === 0 ? (
              <div className="py-10 px-4 rounded-xl bg-gray-900/40 border border-gray-800/70 flex items-center justify-center gap-2 text-sm text-gray-400">
                <Loader2 className="w-4 h-4 animate-spin text-purple-400" />
                <span>Loading hosts and beacons...</span>
              </div>
            ) : hasVisibleBeacons ? (
              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                {filteredBeacons.map((option) => (
                  <BeaconLaunchRow
                    key={`${option.hostId}:${option.beaconId}`}
                    option={option}
                    isLaunching={launchingBeaconId === option.beaconId}
                    onSelect={onSelectLauncherBeacon}
                  />
                ))}
              </div>
            ) : (
              <div className="py-8 px-4 rounded-xl bg-gray-900/40 border border-gray-800/70 text-center space-y-2">
                <p className="text-sm text-gray-300 font-medium">
                  No matching beacons available
                </p>
                <p className="text-xs text-gray-500">
                  {onlineCount === 0 && !showOffline
                    ? "No beacons are currently checking in. Enable 'Show offline' or deploy an agent first."
                    : "Try clearing the filter or inspecting hosts in the Access graph."}
                </p>
              </div>
            )}
          </div>

          {/* Right: Active Server Sessions & Tips */}
          <div className="lg:col-span-5 space-y-5">
            <div className="rounded-xl bg-gray-900/50 border border-gray-800 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-gray-100 uppercase tracking-wider">
                  Active Server Sessions
                </h2>
                <span className="text-xs text-gray-500">
                  {openServerShells.length + openServerPivots.length}
                </span>
              </div>

              {hasActiveServerSessions ? (
                <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
                  {openServerShells.map((shell) => (
                    <ServerShellRow
                      key={`shell-${shell.id}`}
                      shell={shell}
                      onResume={onResumeServerShell}
                    />
                  ))}
                  {openServerPivots.map((pivot) => (
                    <ServerPivotRow
                      key={`pivot-${pivot.id}`}
                      pivot={pivot}
                      onResume={onResumeServerPivot}
                    />
                  ))}
                </div>
              ) : (
                <p className="text-xs text-gray-500 leading-relaxed py-2">
                  No active shells or pivots are currently open on the server. Click any beacon on the left to open your first workspace tab.
                </p>
              )}
            </div>

            <div className="rounded-xl bg-gray-900/40 border border-gray-800/80 p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-gray-300 uppercase tracking-wider">
                <Keyboard className="w-3.5 h-3.5 text-gray-400" />
                <span>Workspace Navigation</span>
              </div>
              <ul className="text-xs text-gray-400 space-y-1.5">
                <li className="flex items-center justify-between gap-2">
                  <span>Switch visible host cluster</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-gray-800 border border-gray-700 font-mono text-[11px] text-gray-300">
                    Ctrl + 1..9
                  </kbd>
                </li>
                <li className="flex items-center justify-between gap-2">
                  <span>Open host session switcher</span>
                  <span className="text-gray-300 font-medium">Click host chip</span>
                </li>
                <li className="flex items-center justify-between gap-2">
                  <span>Terminate shell or pivot tab</span>
                  <span className="text-gray-300 font-medium">× inside switcher</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ShellEmptyLanding;
