import React from "react";
import { Tooltip } from "@chakra-ui/react";
import { BugAntIcon } from "@heroicons/react/24/outline";
import {
  createLucideIcon,
  Ghost,
  History,
  Home,
  LogIn,
  LogOut,
  Network,
  Terminal,
  User,
} from "lucide-react";
import { Link } from "react-router-dom";
import PlaceholderUser from "../../../assets/PlaceholderUser.png";
import { getEnumKey } from "../../../utils/utils";
import { SupportedPlatforms, SupportedTransports } from "../../../utils/enums";
import ShellActionsMenu from "./ShellActionsMenu";
import { KnowledgeCredentialItem, KnowledgeHostItem } from "../hooks/useShellData";

export const GraphStar = createLucideIcon("graph-star", [
  ["path", { d: "m12.342 9.316 1.764-3.527", key: "p1" }],
  ["path", { d: "m12.59 14.545 2.35 3.759", key: "p2" }],
  ["path", { d: "m13.982 12.332 4.03.447", key: "p3" }],
  ["path", { d: "M5.414 17.586 8.88 14.12", key: "p4" }],
  ["path", { d: "m8.966 9.47-3.08-2.64", key: "p5" }],
  ["circle", { cx: "11", cy: "12", r: "3", key: "c0" }],
  ["circle", { cx: "15", cy: "4", r: "2", key: "c1" }],
  ["circle", { cx: "16", cy: "20", r: "2", key: "c2" }],
  ["circle", { cx: "20", cy: "13", r: "2", key: "c3" }],
  ["circle", { cx: "4", cy: "6", r: "2", key: "c4" }],
  ["circle", { cx: "4", cy: "19", r: "2", key: "c5" }],
]);

export const TOOLBAR_BUTTON_BASE =
  "relative inline-flex items-center justify-center w-7 h-7 rounded-md transition-colors";
export const TOOLBAR_BUTTON_INACTIVE =
  "bg-transparent hover:bg-gray-800 text-gray-400 hover:text-white";
export const TOOLBAR_BUTTON_ACTIVE =
  "bg-purple-600 text-white shadow-sm";

interface ShellHeaderProps {
  shellData: any;
  activeUsers?: any[];
  portalId: number | null;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  onExport: () => void;
  onNewPortal: () => void;
  onSshConnect: (target: string, credentialId?: string) => void;
  onPtyOpen: () => void;
  onGhostOpen?: () => void;
  onSendCtrlC: () => void;
  onSendCtrlR: () => void;
  onClosePortal: () => void;
  onSpawnFreshShell?: () => void;
  onReplayTutorial?: () => void;
  onToggleHistory?: () => void;
  historyOpen?: boolean;
  historyCount?: number;
  activeQueueCount?: number;
  onToggleHosts?: () => void;
  hostsOpen?: boolean;
  onTogglePivots?: () => void;
  pivotsOpen?: boolean;
  pivotCount?: number;
  onToggleNux?: () => void;
  nuxOpen?: boolean;
  onToggleComposer?: () => void;
  composerOpen?: boolean;
  sshModalOpenExternal?: boolean;
  sshModalInitialTarget?: string;
  sshModalInitialCredentialId?: string;
  onCloseSshModalExternal?: () => void;
  credentials?: KnowledgeCredentialItem[];
  hosts?: KnowledgeHostItem[];
  onCredentialCreated?: (cred: KnowledgeCredentialItem, targetHostId?: string) => void;
  onLoadIntoComposer?: (code: string) => void;
  actionsMenuTourOpen?: boolean;
}

const ShellHeader: React.FC<ShellHeaderProps> = ({
  shellData,
  activeUsers,
  portalId,
  sidebarOpen = false,
  onToggleSidebar,
  onExport,
  onNewPortal,
  onSshConnect,
  onPtyOpen,
  onGhostOpen,
  onSendCtrlC,
  onSendCtrlR,
  onClosePortal,
  onSpawnFreshShell,
  onReplayTutorial,
  onToggleHistory,
  historyOpen = false,
  activeQueueCount = 0,
  onToggleHosts,
  hostsOpen = false,
  onTogglePivots,
  pivotsOpen = false,
  pivotCount = 0,
  sshModalOpenExternal,
  sshModalInitialTarget,
  sshModalInitialCredentialId,
  onCloseSshModalExternal,
  credentials,
  hosts,
  onCredentialCreated,
  onLoadIntoComposer,
  actionsMenuTourOpen = false,
}) => {
  return (
    <div className="relative z-30 bg-gray-900 px-3 py-1 border-b border-gray-800 flex flex-wrap justify-between items-center gap-2 text-xs text-gray-200">
      {/* Left: Sidebar Toggle, Breadcrumbs & Context */}
      <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
        <button
          type="button"
          data-tour="shell-sidebar-toggle"
          data-testid="status-bar-sidebar-toggle"
          aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          aria-expanded={sidebarOpen}
          title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          onClick={onToggleSidebar}
          className={`inline-flex items-center justify-center w-7 h-7 rounded-md transition-colors ${
            sidebarOpen
              ? "bg-gray-800 text-white"
              : "text-gray-400 hover:bg-gray-800 hover:text-white"
          }`}
        >
          {sidebarOpen ? (
            <LogIn
              data-testid="sidebar-toggle-login-icon"
              className="w-4 h-4 -scale-x-100"
            />
          ) : (
            <LogOut data-testid="sidebar-toggle-logout-icon" className="w-4 h-4" />
          )}
        </button>

        <Link
          to="/"
          className="inline-flex items-center justify-center w-7 h-7 rounded-md hover:bg-gray-800 text-gray-400 hover:text-white transition-colors"
          title="Return Home"
        >
          <Home className="w-4 h-4" />
        </Link>

        {shellData?.node?.beacon?.host && (
          <>
            <span className="text-gray-600">/</span>
            <Tooltip
              label={
                <div className="flex flex-col text-xs p-1">
                  <span>Host: {shellData.node.beacon.host.name}</span>
                  <span>Primary IP: {shellData.node.beacon.host.primaryIP || "N/A"}</span>
                  {shellData.node.beacon.host.externalIP && (
                    <span>External IP: {shellData.node.beacon.host.externalIP}</span>
                  )}
                  <span>
                    Platform: {getEnumKey(SupportedPlatforms, shellData.node.beacon.host.platform)}
                  </span>
                </div>
              }
              bg="#111827"
              color="white"
              borderRadius="md"
              border="1px solid #374151"
              hasArrow
            >
              <Link
                to={`/hosts/${shellData.node.beacon.host.id}`}
                className="flex items-center gap-1.5 px-2 py-1 rounded-md hover:bg-gray-800 text-purple-300 font-semibold transition-colors"
              >
                <BugAntIcon className="w-4 h-4 shrink-0" />
                <span>{shellData.node.beacon.host.name}</span>
              </Link>
            </Tooltip>
          </>
        )}

        {shellData?.node?.beacon && (
          <>
            <span className="text-gray-600">/</span>
            <Tooltip
              label={
                <div className="flex flex-col text-xs p-1">
                  <span>Beacon: {shellData.node.beacon.name}</span>
                  <span>Agent: {shellData.node.beacon.agentIdentifier || "N/A"}</span>
                  <span>
                    Transport: {getEnumKey(SupportedTransports, shellData.node.beacon.transport)}
                  </span>
                </div>
              }
              bg="#111827"
              color="white"
              borderRadius="md"
              border="1px solid #374151"
              hasArrow
            >
              <div className="flex items-center gap-1.5 px-2 py-1 rounded-md text-gray-200 cursor-default">
                <Terminal className="w-4 h-4 text-gray-400 shrink-0" />
                <span>{shellData.node.beacon.name}</span>
              </div>
            </Tooltip>

            {shellData.node.beacon.principal && (
              <>
                <span className="text-gray-600">/</span>
                <div className="flex items-center gap-1.5 px-2 py-1 rounded-md text-gray-200 cursor-default">
                  <User
                    data-testid="shell-breadcrumb-user-icon"
                    className="hidden sm:block w-4 h-4 text-gray-400 shrink-0"
                  />
                  <span>{shellData.node.beacon.principal}</span>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* Right: Unified Action Toolbar */}
      <div className="flex items-center gap-2 ml-auto">
        {activeUsers && activeUsers.length > 0 && (
          <>
            <div className="flex -space-x-1.5 overflow-hidden">
              {activeUsers.map((user: any) => (
                <Tooltip key={user.id} label={user.name} hasArrow>
                  <img
                    className="inline-block h-6 w-6 rounded-full ring-2 ring-gray-900 bg-gray-200 object-cover"
                    src={user.photoURL || PlaceholderUser}
                    alt={user.name}
                    onError={(e) => {
                      (e.target as HTMLImageElement).src = PlaceholderUser;
                    }}
                  />
                </Tooltip>
              ))}
            </div>
            <div
              data-testid="shell-header-users-divider"
              className="h-4 w-px bg-gray-800"
              aria-hidden="true"
            />
          </>
        )}

        <div
          data-testid="shell-header-toolbar"
          className="flex items-center gap-1"
        >
          <Tooltip
            label={
              portalId
                ? "Ghost Shell"
                : "Ghost Shell unavailable in async mode, please create a portal first."
            }
            bg="#111827"
            color="white"
            borderRadius="md"
            border="1px solid #374151"
            hasArrow
          >
            <span className="inline-flex">
              <button
                type="button"
                data-testid="shell-header-ghost-button"
                onClick={() => onGhostOpen?.()}
                disabled={!portalId}
                aria-label="Ghost Shell"
                className={`${TOOLBAR_BUTTON_BASE} ${
                  portalId
                    ? TOOLBAR_BUTTON_INACTIVE
                    : "bg-transparent text-gray-600 cursor-not-allowed opacity-60"
                }`}
              >
                <Ghost className="w-4 h-4" />
              </button>
            </span>
          </Tooltip>

          {/* Access Drawer Toggle */}
          {onToggleHosts && (
            <Tooltip
              label="Access"
              bg="#111827"
              color="white"
              borderRadius="md"
              border="1px solid #374151"
              hasArrow
            >
              <button
                type="button"
                data-tour="shell-access"
                onClick={onToggleHosts}
                aria-label="Toggle access"
                aria-pressed={hostsOpen}
                className={`${TOOLBAR_BUTTON_BASE} ${
                  hostsOpen ? TOOLBAR_BUTTON_ACTIVE : TOOLBAR_BUTTON_INACTIVE
                }`}
              >
                <Network className="w-4 h-4" />
              </button>
            </Tooltip>
          )}

          {/* Pivots Drawer Toggle (badge only for active sessions) */}
          {onTogglePivots && (
            <Tooltip
              label="Pivots"
              bg="#111827"
              color="white"
              borderRadius="md"
              border="1px solid #374151"
              hasArrow
            >
              <button
                type="button"
                data-tour="shell-pivots"
                onClick={onTogglePivots}
                aria-label="Toggle pivots"
                className={`${TOOLBAR_BUTTON_BASE} ${
                  pivotsOpen ? TOOLBAR_BUTTON_ACTIVE : TOOLBAR_BUTTON_INACTIVE
                }`}
              >
                <GraphStar className="w-4 h-4" />
                {pivotCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-emerald-600 text-white text-[10px] font-bold flex items-center justify-center leading-none">
                    {pivotCount}
                  </span>
                )}
              </button>
            </Tooltip>
          )}

          {/* History Drawer Toggle (badge only for active queued/executing tasks) */}
          {onToggleHistory && (
            <Tooltip
              label="History"
              bg="#111827"
              color="white"
              borderRadius="md"
              border="1px solid #374151"
              hasArrow
            >
              <button
                type="button"
                data-tour="shell-history"
                onClick={onToggleHistory}
                aria-label="Toggle command history"
                className={`${TOOLBAR_BUTTON_BASE} ${
                  historyOpen ? TOOLBAR_BUTTON_ACTIVE : TOOLBAR_BUTTON_INACTIVE
                }`}
              >
                <History className="w-4 h-4" />
                {activeQueueCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-gray-900 text-[10px] font-bold flex items-center justify-center leading-none">
                    {activeQueueCount}
                  </span>
                )}
              </button>
            </Tooltip>
          )}

          {/* Shell Actions Menu */}
          <ShellActionsMenu
            portalId={portalId}
            onExport={onExport}
            onNewPortal={onNewPortal}
            onSshConnect={onSshConnect}
            onPtyOpen={onPtyOpen}
            onSendCtrlC={onSendCtrlC}
            onSendCtrlR={onSendCtrlR}
            onClosePortal={onClosePortal}
            onSpawnFreshShell={onSpawnFreshShell}
            onReplayTutorial={onReplayTutorial}
            sshModalOpenExternal={sshModalOpenExternal}
            sshModalInitialTarget={sshModalInitialTarget}
            sshModalInitialCredentialId={sshModalInitialCredentialId}
            onCloseSshModalExternal={onCloseSshModalExternal}
            credentials={credentials}
            hosts={hosts}
            currentHostId={shellData?.node?.beacon?.host?.id}
            onCredentialCreated={onCredentialCreated}
            onLoadIntoComposer={onLoadIntoComposer}
            buttonClassName={`${TOOLBAR_BUTTON_BASE} ${TOOLBAR_BUTTON_INACTIVE}`}
            forceOpen={actionsMenuTourOpen}
          />
        </div>
      </div>
    </div>
  );
};

export default ShellHeader;
