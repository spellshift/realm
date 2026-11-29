import React, { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownRight, Monitor, Plus, SquareTerminal } from "lucide-react";
import eldritchLogo from "../../../assets/eldrich.png";
import { isPrivilegedPrincipal } from "../../../components/hosts-tree/hostsTreeUtils";
import { KnowledgeHostItem, KnowledgeShellItem, ShellPivotItem } from "../hooks/useShellData";
import {
  buildLauncherPivotHosts,
  collectActiveSessionHostContext,
  doesHostHaveActiveSession,
  LauncherActionMode,
  LauncherBeaconOption,
  NetworkHostDraft,
  parseNetworkHostDraftFromQuery,
} from "../utils/workspaceClusterUtils";
import HostPlatformIcon from "./HostPlatformIcon";
import ShellTooltip from "./ShellTooltip";

export interface NewTabLauncherPopoverProps {
  isOpen: boolean;
  options: LauncherBeaconOption[];
  pivotHosts?: KnowledgeHostItem[];
  hostShells?: KnowledgeShellItem[];
  pivots?: ShellPivotItem[];
  openShellIds: Set<string>;
  position: { left: number; top: number };
  onClose: () => void;
  onSelectBeacon: (option: LauncherBeaconOption) => void;
  onSelectPty?: (option: LauncherBeaconOption) => void;
  onSelectPivotHost?: (host: KnowledgeHostItem) => void;
  onCreateNetworkHost?: (draft: NetworkHostDraft) => void;
}

const EMPTY_NETWORK_HOST_DRAFT: NetworkHostDraft = {
  kind: "ip",
  rawQuery: "",
  ipAddress: "",
  name: "",
  openPorts: [],
};

const MODE_OPTIONS: {
  value: LauncherActionMode;
  label: string;
  title: string;
}[] = [
  {
    value: "shell",
    label: "Eldritch Shell",
    title: "Open a new Eldritch shell on selected beacon",
  },
  {
    value: "pty",
    label: "PTY",
    title: "Open a new PTY session on selected beacon",
  },
  {
    value: "pivot",
    label: "Pivot",
    title: "Open Pivot modal for selected host",
  },
];

const NewTabLauncherPopover: React.FC<NewTabLauncherPopoverProps> = ({
  isOpen,
  options,
  pivotHosts = [],
  hostShells = [],
  pivots = [],
  position,
  onClose,
  onSelectBeacon,
  onSelectPty,
  onSelectPivotHost,
  onCreateNetworkHost,
}) => {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<LauncherActionMode>("shell");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) {
      setQuery("");
      setMode("shell");
      return;
    }
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [isOpen]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((item) =>
      `${item.hostName} ${item.hostIp || ""} ${item.beaconName} ${item.principal || ""} ${item.transport}`
        .toLowerCase()
        .includes(q)
    );
  }, [options, query]);

  const activeSessionCtx = useMemo(
    () => collectActiveSessionHostContext(hostShells, pivots),
    [hostShells, pivots]
  );

  const availablePivotHosts = useMemo(
    () => buildLauncherPivotHosts(pivotHosts, hostShells, pivots),
    [pivotHosts, hostShells, pivots]
  );

  const filteredPivotHosts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return availablePivotHosts;
    return availablePivotHosts.filter((host) => {
      const portsText = (host.openPorts || []).join(" ");
      return `${host.name} ${host.hostname || ""} ${host.ipAddress || ""} ${host.primaryIP || ""} ${host.externalIP || ""} ${host.subnet || ""} ${portsText}`
        .toLowerCase()
        .includes(q);
    });
  }, [availablePivotHosts, query]);

  const trimmedQuery = query.trim();
  const networkHostDraft = useMemo(
    () => (trimmedQuery ? parseNetworkHostDraftFromQuery(trimmedQuery) : null),
    [trimmedQuery]
  );

  const hasExactMatch = useMemo(() => {
    if (!trimmedQuery || !networkHostDraft) return false;
    const token = (networkHostDraft.ipAddress || networkHostDraft.name || trimmedQuery)
      .trim()
      .toLowerCase();
    if (!token) return false;
    if (mode === "pivot") {
      return filteredPivotHosts.some((host) =>
        [host.name, host.hostname, host.ipAddress, host.primaryIP, host.externalIP]
          .filter(Boolean)
          .some((val) => String(val).trim().toLowerCase() === token)
      );
    }
    return filteredOptions.some((item) =>
      [item.hostName, item.hostIp, item.beaconName]
        .filter(Boolean)
        .some((val) => String(val).trim().toLowerCase() === token)
    );
  }, [filteredOptions, filteredPivotHosts, mode, networkHostDraft, trimmedQuery]);

  if (!isOpen) {
    return null;
  }

  const isEmptyForMode =
    mode === "pivot" ? filteredPivotHosts.length === 0 : filteredOptions.length === 0;
  const canCreateQueryHost = Boolean(
    trimmedQuery && networkHostDraft && !hasExactMatch && onCreateNetworkHost
  );
  const showEmptyCreatePrompt = Boolean(canCreateQueryHost && isEmptyForMode);
  const showFooterCreateOption = Boolean(
    onCreateNetworkHost &&
      ((canCreateQueryHost && !isEmptyForMode) || (mode === "pivot" && !trimmedQuery))
  );

  const searchPlaceholder =
    mode === "pivot"
      ? "New pivot to host..."
      : mode === "pty"
      ? "New PTY on beacon..."
      : "New Eldritch shell...";

  const draftPreview = networkHostDraft
    ? networkHostDraft.kind === "ip"
      ? `IP: ${networkHostDraft.ipAddress}${
          networkHostDraft.openPorts.length > 0
            ? ` · port ${networkHostDraft.openPorts.join(", ")}`
            : ""
        }`
      : `Hostname: ${networkHostDraft.name}${
          networkHostDraft.openPorts.length > 0
            ? ` · port ${networkHostDraft.openPorts.join(", ")}`
            : ""
        }`
    : "";

  const renderCreateNetworkHostRow = (
    draftToUse: NetworkHostDraft,
    headline: React.ReactNode,
    subtitle: string
  ) => (
    <button
      type="button"
      data-testid="launcher-create-network-host"
      onClick={() => {
        onCreateNetworkHost?.(draftToUse);
        onClose();
      }}
      className="group w-full px-3 py-2.5 flex items-center gap-2.5 text-left hover:bg-[#232838] transition-colors"
    >
      <span className="relative inline-flex items-center justify-center shrink-0 text-purple-300">
        <Monitor className="w-4 h-4" />
        <Plus className="w-2.5 h-2.5 absolute -top-1 -right-1 bg-[#181b24] group-hover:bg-[#232838] rounded-full stroke-[2.5]" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-white truncate">{headline}</div>
        <div className="text-[11px] text-gray-400 truncate font-mono">{subtitle}</div>
      </div>
    </button>
  );

  return (
    <div
      data-testid="new-tab-launcher-popover"
      style={{ left: position.left, top: position.top }}
      onClick={(e) => e.stopPropagation()}
      className="fixed w-[352px] max-w-[calc(100vw-16px)] z-40 rounded-lg bg-[#181b24] border border-[#374151] shadow-2xl overflow-hidden text-xs text-gray-200"
    >
      <div className="p-2 border-b border-[#2d3345] flex items-center gap-1.5">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={searchPlaceholder}
          aria-label="Search hosts or beacons"
          className="flex-1 min-w-0 bg-[#11131a] border border-[#374151] rounded px-2.5 py-1.5 text-xs text-white placeholder-gray-400 focus:outline-none focus:border-purple-500"
        />

        <div
          role="group"
          aria-label="Session launch mode"
          data-testid="launcher-action-segmented-control"
          className="shrink-0 inline-flex items-center p-0.5 rounded-md bg-[#11131a] border border-[#2d3345]"
        >
          {MODE_OPTIONS.map((opt) => {
            const isSelected = mode === opt.value;
            return (
              <ShellTooltip key={opt.value} label={opt.title} placement="top">
                <button
                  type="button"
                  data-testid={`launcher-mode-${opt.value}`}
                  aria-label={opt.label}
                  aria-pressed={isSelected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setMode(opt.value)}
                  className={`inline-flex items-center justify-center w-7 h-6 rounded transition-colors ${
                    isSelected
                      ? "bg-purple-600/30 text-white border border-purple-400/50 shadow-sm"
                      : "text-gray-400 hover:text-gray-200 border border-transparent"
                  }`}
                >
                  {opt.value === "shell" && (
                    <img
                      src={eldritchLogo}
                      alt=""
                      draggable={false}
                      className="w-3.5 h-3.5 rounded-sm object-contain"
                    />
                  )}
                  {opt.value === "pty" && <SquareTerminal className="w-3.5 h-3.5" />}
                  {opt.value === "pivot" && <CornerDownRight className="w-3.5 h-3.5" />}
                </button>
              </ShellTooltip>
            );
          })}
        </div>
      </div>

      <div className="max-h-60 overflow-y-auto shell-scrollbar divide-y divide-[#232836]">
        {showEmptyCreatePrompt && networkHostDraft ? (
          renderCreateNetworkHostRow(
            networkHostDraft,
            <>
              Create Host{" "}
              <span className="font-mono text-purple-300">{trimmedQuery}</span>
            </>,
            draftPreview
          )
        ) : mode === "pivot" ? (
          filteredPivotHosts.length === 0 ? (
            <>
              <div className="px-3 py-4 text-center text-gray-400">
                No hosts available.
              </div>
              {showFooterCreateOption &&
                renderCreateNetworkHostRow(
                  networkHostDraft || EMPTY_NETWORK_HOST_DRAFT,
                  "Create Host",
                  "Add a pivot target host"
                )}
            </>
          ) : (
            <>
              {filteredPivotHosts.map((host) => {
                const hostIp = host.ipAddress || host.primaryIP || host.externalIP || "";
                const portsLabel =
                  host.openPorts && host.openPorts.length > 0
                    ? host.openPorts
                        .slice(0, 3)
                        .map((p) => `:${p}`)
                        .join(", ")
                    : "";
                const credCount = host.credentials?.length || host.credentialCount || 0;
                const credLabel =
                  credCount > 0 ? `${credCount} cred${credCount === 1 ? "" : "s"}` : "";
                const subDetails = [host.subnet, portsLabel, credLabel].filter(Boolean).join(" · ");
                const isHostActive = doesHostHaveActiveSession(host, activeSessionCtx);
                const isHostPrivileged = (host.beacons || []).some(
                  (b) => b.isOnline && isPrivilegedPrincipal(b.principal)
                );

                return (
                  <button
                    key={host.id}
                    type="button"
                    data-testid={`launcher-pivot-host-${host.id}`}
                    data-active-session={isHostActive ? "true" : undefined}
                    onClick={() => {
                      onSelectPivotHost?.(host);
                      onClose();
                    }}
                    className="w-full px-3 py-2 flex items-center gap-2 text-left hover:bg-[#232838] transition-colors"
                  >
                    <HostPlatformIcon
                      platform={host.platform}
                      privileged={isHostPrivileged}
                      badgeBgClass="bg-[#181b24]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-white truncate">
                        <span>{host.name || hostIp || host.id}</span>{" "}
                        {hostIp && hostIp !== host.name && (
                          <span className="text-gray-500 font-mono">{hostIp}</span>
                        )}
                      </div>
                      {subDetails && (
                        <div className="text-xs text-gray-400 truncate font-mono">
                          {subDetails}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
              {showFooterCreateOption &&
                renderCreateNetworkHostRow(
                  networkHostDraft || EMPTY_NETWORK_HOST_DRAFT,
                  networkHostDraft ? (
                    <>
                      Create Host{" "}
                      <span className="font-mono text-purple-300">{trimmedQuery}</span>
                    </>
                  ) : (
                    "Create Host"
                  ),
                  networkHostDraft ? draftPreview : "Add a pivot target host"
                )}
            </>
          )
        ) : filteredOptions.length === 0 ? (
          <div className="px-3 py-5 text-center text-gray-400">
            No matching hosts or beacons.
          </div>
        ) : (
          <>
            {filteredOptions.map((item) => (
              <button
                key={`${item.hostId}:${item.beaconId}`}
                type="button"
                data-testid={`launcher-item-${item.beaconId}`}
                onClick={() => {
                  if (mode === "pty" && onSelectPty) {
                    onSelectPty(item);
                  } else {
                    onSelectBeacon(item);
                  }
                  onClose();
                }}
                className="w-full px-3 py-2 flex items-center gap-2 text-left hover:bg-[#232838] transition-colors"
              >
                <HostPlatformIcon
                  platform={item.platform}
                  privileged={item.privileged}
                  badgeBgClass="bg-[#181b24]"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-white truncate">
                    <span className={item.offline ? "line-through text-gray-500" : ""}>
                      {item.hostName}
                    </span>{" "}
                    {item.hostIp && (
                      <span className="text-gray-500 font-mono">{item.hostIp}</span>
                    )}
                  </div>
                  <div className="text-xs text-gray-400 truncate">
                    {item.beaconName}
                    {item.principal ? ` · ${item.principal}` : ""} · {item.transport}
                  </div>
                </div>
              </button>
            ))}
            {showFooterCreateOption &&
              networkHostDraft &&
              renderCreateNetworkHostRow(
                networkHostDraft,
                <>
                  Create Host{" "}
                  <span className="font-mono text-purple-300">{trimmedQuery}</span>
                </>,
                draftPreview
              )}
          </>
        )}
      </div>
    </div>
  );
};

export default NewTabLauncherPopover;
