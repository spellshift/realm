import React from "react";
import {
  History,
  LogIn,
  LogOut,
  Network,
} from "lucide-react";
import PlaceholderUser from "../../../assets/PlaceholderUser.png";
import HostClusterBar, { HostClusterBarProps } from "./HostClusterBar";
import ShellActionsMenu from "./ShellActionsMenu";
import ShellTooltip from "./ShellTooltip";
import { KnowledgeCredentialItem, KnowledgeHostItem } from "../hooks/useShellData";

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
  clusterBarProps?: HostClusterBarProps;
  onExport: () => void;
  onNewPortal: () => void;
  onSshConnect: (target: string, credentialId?: string) => void;
  onPtyOpen: () => void;
  onSendCtrlC: () => void;
  onSendCtrlR: () => void;
  onClosePortal: () => void;
  onSpawnFreshShell?: () => void;
  onNewHost?: () => void;
  onNewCredential?: () => void;
  onReplayTutorial?: () => void;
  onToggleHistory?: () => void;
  historyOpen?: boolean;
  historyCount?: number;
  activeQueueCount?: number;
  onToggleHosts?: () => void;
  hostsOpen?: boolean;
  onToggleNux?: () => void;
  nuxOpen?: boolean;
  onToggleComposer?: () => void;
  composerOpen?: boolean;
  sshModalOpenExternal?: boolean;
  sshModalInitialTarget?: string;
  sshModalInitialCredentialId?: string;
  sshModalInitialHostId?: string;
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
  clusterBarProps,
  onExport,
  onNewPortal,
  onSshConnect,
  onPtyOpen,
  onSendCtrlC,
  onSendCtrlR,
  onClosePortal,
  onSpawnFreshShell,
  onNewHost,
  onNewCredential,
  onReplayTutorial,
  onToggleHistory,
  historyOpen = false,
  activeQueueCount = 0,
  onToggleHosts,
  hostsOpen = false,
  sshModalOpenExternal,
  sshModalInitialTarget,
  sshModalInitialCredentialId,
  sshModalInitialHostId,
  onCloseSshModalExternal,
  credentials,
  hosts,
  onCredentialCreated,
  onLoadIntoComposer,
  actionsMenuTourOpen = false,
}) => {
  return (
    <div className="relative z-30 bg-gray-900 px-3 border-b border-gray-800 flex items-stretch gap-2 text-xs text-gray-200 min-w-0 min-h-[42px]">
      {/* Left: Sidebar Toggle */}
      <div className="flex items-center shrink-0 py-1.5">
        <ShellTooltip
          label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          placement="bottom"
        >
          <button
            type="button"
            data-tour="shell-sidebar-toggle"
            data-testid="status-bar-sidebar-toggle"
            aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            aria-expanded={sidebarOpen}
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
        </ShellTooltip>
      </div>

      {/* Center: Host Cluster Strip */}
      <div className="flex-1 min-w-0 flex items-stretch">
        {clusterBarProps && <HostClusterBar {...clusterBarProps} />}
      </div>

      {/* Right: Unified Action Toolbar */}
      <div className="flex items-center gap-2 shrink-0 ml-auto py-1.5">
        {activeUsers && activeUsers.length > 0 && (
          <>
            <div className="flex -space-x-1.5 overflow-hidden">
              {activeUsers.map((user: any) => (
                <ShellTooltip key={user.id} label={user.name} placement="bottom">
                  <img
                    className="inline-block h-6 w-6 rounded-full ring-2 ring-gray-900 bg-gray-200 object-cover"
                    src={user.photoURL || PlaceholderUser}
                    alt={user.name}
                    onError={(e) => {
                      (e.target as HTMLImageElement).src = PlaceholderUser;
                    }}
                  />
                </ShellTooltip>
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
          {/* Access Drawer Toggle */}
          {onToggleHosts && (
            <ShellTooltip label="Access" placement="bottom">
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
            </ShellTooltip>
          )}

          {/* History Drawer Toggle (badge only for active queued/executing tasks) */}
          {onToggleHistory && (
            <ShellTooltip label="History" placement="bottom">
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
            </ShellTooltip>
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
            onNewHost={onNewHost}
            onNewCredential={onNewCredential}
            onReplayTutorial={onReplayTutorial}
            sshModalOpenExternal={sshModalOpenExternal}
            sshModalInitialTarget={sshModalInitialTarget}
            sshModalInitialCredentialId={sshModalInitialCredentialId}
            sshModalInitialHostId={sshModalInitialHostId}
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
