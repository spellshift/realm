import React, { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { KnowledgeHostItem, KnowledgeShellItem, ShellPivotItem } from "../hooks/useShellData";
import { LauncherBeaconOption, NetworkHostDraft } from "../utils/workspaceClusterUtils";
import NewTabLauncherPopover from "./NewTabLauncherPopover";
import ShellTooltip from "./ShellTooltip";

export interface ShellEmptyLandingProps {
  options?: LauncherBeaconOption[];
  pivotHosts?: KnowledgeHostItem[];
  hostShells?: KnowledgeShellItem[];
  pivots?: ShellPivotItem[];
  openShellIds?: Set<string>;
  onSelectBeacon: (option: LauncherBeaconOption) => void;
  onSelectPty?: (option: LauncherBeaconOption) => void;
  onSelectPivotHost?: (host: KnowledgeHostItem) => void;
  onCreateNetworkHost?: (draft: NetworkHostDraft) => void;
}

const EMPTY_OPEN_SHELL_IDS = new Set<string>();

const ShellEmptyLanding: React.FC<ShellEmptyLandingProps> = ({
  options = [],
  pivotHosts = [],
  hostShells = [],
  pivots = [],
  openShellIds = EMPTY_OPEN_SHELL_IDS,
  onSelectBeacon,
  onSelectPty,
  onSelectPivotHost,
  onCreateNetworkHost,
}) => {
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [launcherPos, setLauncherPos] = useState({ left: 8, top: 36 });
  const plusBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!launcherOpen || !plusBtnRef.current) return;
    const rect = plusBtnRef.current.getBoundingClientRect();
    const maxW = typeof window !== "undefined" ? window.innerWidth : 1200;
    const centeredLeft = rect.left > 0 ? rect.left + rect.width / 2 - 176 : 8;
    setLauncherPos({
      left: Math.max(8, Math.min(centeredLeft, Math.max(8, maxW - 360))),
      top: Math.max(36, rect.bottom + 8),
    });
  }, [launcherOpen]);

  useEffect(() => {
    if (!launcherOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLauncherOpen(false);
      }
    };
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest("[data-testid='new-tab-launcher-popover']") ||
        target.closest("[data-testid='landing-open-launcher-btn']")
      ) {
        return;
      }
      setLauncherOpen(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [launcherOpen]);

  return (
    <div
      data-testid="shell-empty-landing"
      className="flex-1 flex items-center justify-center bg-[#11131a] text-gray-200 px-6"
    >
      <div className="inline-flex items-center gap-2.5 text-sm text-gray-400">
        <span>Open a new shell</span>
        <ShellTooltip label="New tab" placement="bottom">
          <button
            ref={plusBtnRef}
            type="button"
            data-testid="landing-open-launcher-btn"
            aria-label="Open a new shell"
            aria-expanded={launcherOpen}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setLauncherOpen((prev) => !prev)}
            className="shrink-0 w-7 h-7 inline-flex items-center justify-center rounded-md border border-gray-700/80 bg-[#171b24] text-gray-300 hover:text-white hover:bg-gray-800 hover:border-gray-600 transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
        </ShellTooltip>
      </div>

      <NewTabLauncherPopover
        isOpen={launcherOpen}
        options={options}
        pivotHosts={pivotHosts}
        hostShells={hostShells}
        pivots={pivots}
        openShellIds={openShellIds}
        position={launcherPos}
        onClose={() => setLauncherOpen(false)}
        onSelectBeacon={onSelectBeacon}
        onSelectPty={onSelectPty}
        onSelectPivotHost={onSelectPivotHost}
        onCreateNetworkHost={onCreateNetworkHost}
      />
    </div>
  );
};

export default ShellEmptyLanding;
