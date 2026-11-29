import React, { useEffect, useMemo, useRef, useState } from "react";
import { LauncherBeaconOption } from "../utils/workspaceClusterUtils";
import HostPlatformIcon from "./HostPlatformIcon";

export interface NewTabLauncherPopoverProps {
  isOpen: boolean;
  options: LauncherBeaconOption[];
  openShellIds: Set<string>;
  position: { left: number; top: number };
  onClose: () => void;
  onSelectBeacon: (option: LauncherBeaconOption) => void;
}

const NewTabLauncherPopover: React.FC<NewTabLauncherPopoverProps> = ({
  isOpen,
  options,
  openShellIds,
  position,
  onClose,
  onSelectBeacon,
}) => {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) {
      setQuery("");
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

  if (!isOpen) {
    return null;
  }

  return (
    <div
      data-testid="new-tab-launcher-popover"
      style={{ left: position.left, top: position.top }}
      onClick={(e) => e.stopPropagation()}
      className="fixed w-80 max-w-[calc(100vw-16px)] z-40 rounded-lg bg-[#181b24] border border-[#374151] shadow-2xl overflow-hidden text-xs text-gray-200"
    >
      <div className="p-2 border-b border-[#2d3345]">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Open host or beacon..."
          aria-label="Open host or beacon"
          className="w-full bg-[#11131a] border border-[#374151] rounded px-2.5 py-1.5 text-xs text-white placeholder-gray-400 focus:outline-none focus:border-purple-500"
        />
      </div>
      <div className="max-h-60 overflow-y-auto divide-y divide-[#232836]">
        {filteredOptions.length === 0 ? (
          <div className="px-3 py-5 text-center text-gray-400">
            No matching hosts or beacons.
          </div>
        ) : (
          filteredOptions.map((item) => {
            const isOpenInWorkspace = Boolean(
              item.existingShellId && openShellIds.has(item.existingShellId)
            );
            return (
              <button
                key={`${item.hostId}:${item.beaconId}`}
                type="button"
                data-testid={`launcher-item-${item.beaconId}`}
                onClick={() => {
                  onSelectBeacon(item);
                  onClose();
                }}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#232838] transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <HostPlatformIcon
                    platform={item.platform}
                    privileged={item.privileged}
                    badgeBgClass="bg-[#181b24]"
                  />
                  <div className="min-w-0">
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
                </div>
                <span
                  className={`shrink-0 px-2 py-0.5 rounded text-xs font-medium ${
                    isOpenInWorkspace
                      ? "text-purple-300 bg-purple-600/20"
                      : "text-gray-300 bg-gray-800"
                  }`}
                >
                  {isOpenInWorkspace ? "Focus" : "Open"}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};

export default NewTabLauncherPopover;
