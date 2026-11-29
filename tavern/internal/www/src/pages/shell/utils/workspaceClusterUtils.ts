import {
  extractPivotTargetHost,
  formatPivotTabLabel,
  hasPivotActivity,
  isBeaconOnline,
} from "./networkGraphUtils";
import { isPrivilegedPrincipal } from "../../../components/hosts-tree/hostsTreeUtils";
import { getEnumKey } from "../../../utils/utils";
import { SupportedPlatforms, SupportedTransports } from "../../../utils/enums";
import { KnowledgeHostItem, KnowledgeShellItem, ShellPivotItem } from "../hooks/useShellData";

export type WorkspaceTabKind = "shell" | "pty" | "pivot";

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  hostId: string;
  hostName: string;
  hostIp?: string;
  platform?: string;
  beaconId?: string;
  beaconName: string;
  principal?: string;
  privileged?: boolean;
  transport?: string;
  shellId: string;
  pivotId?: string;
  portalId?: number | null;
  target?: string;
  credentialId?: string;
  customTitle?: string;
  portalActive?: boolean;
  closedAt?: string | null;
  offline?: boolean;
  createdAt?: string;
}

export interface HostClusterGroup {
  hostId: string;
  hostName: string;
  hostIp?: string;
  platform?: string;
  privileged: boolean;
  tabs: WorkspaceTab[];
  displayedTab: WorkspaceTab;
  isActiveCluster: boolean;
}

export interface LauncherBeaconOption {
  hostId: string;
  hostName: string;
  hostIp?: string;
  platform?: string;
  beaconId: string;
  beaconName: string;
  principal?: string;
  privileged: boolean;
  transport: string;
  interval?: number | null;
  offline: boolean;
  existingShellId?: string;
}

export const KIND_SORT_ORDER: Record<WorkspaceTabKind, number> = {
  shell: 0,
  pty: 1,
  pivot: 2,
};

export function formatPlatformKey(platform?: string | null): "windows" | "linux" | "macos" | "unknown" {
  const normalized = String(platform || "").trim().toLowerCase();
  if (normalized === "platform_windows" || normalized === "windows") return "windows";
  if (normalized === "platform_linux" || normalized === "linux") return "linux";
  if (normalized === "platform_macos" || normalized === "macos" || normalized === "darwin") {
    return "macos";
  }
  const enumKey = getEnumKey(SupportedPlatforms, platform);
  if (enumKey === "Windows") return "windows";
  if (enumKey === "Linux") return "linux";
  if (enumKey === "MacOS") return "macos";
  return "unknown";
}

export function formatTransportShort(transport?: string | null): string {
  const key = getEnumKey(SupportedTransports, transport);
  if (key && key !== "Transport_Unspecified") {
    if (key === "GRPC") return "gRPC";
    return key;
  }
  const raw = String(transport || "").replace(/^TRANSPORT_/i, "").trim();
  if (!raw || raw.toUpperCase() === "UNSPECIFIED") return "HTTP";
  if (raw.toUpperCase() === "GRPC") return "gRPC";
  return raw;
}

export function sortHostTabs(tabs: WorkspaceTab[]): WorkspaceTab[] {
  return [...tabs].sort((a, b) => {
    const kindDiff = (KIND_SORT_ORDER[a.kind] ?? 9) - (KIND_SORT_ORDER[b.kind] ?? 9);
    if (kindDiff !== 0) {
      return kindDiff;
    }
    return 0;
  });
}

export function getTabDisplayLabel(tab: WorkspaceTab): string {
  if (tab.customTitle && tab.customTitle.trim()) {
    return tab.customTitle.trim();
  }
  if (tab.kind === "pivot") {
    return formatPivotTabLabel({
      type: "ssh",
      target: tab.target || "SSH",
      customTitle: tab.customTitle,
    });
  }
  return tab.beaconName || (tab.kind === "pty" ? "PTY" : `Shell #${tab.shellId}`);
}

export function getTabSwitcherSecondaryLabel(tab: WorkspaceTab): string {
  if (tab.kind === "pivot") {
    const proto = (tab.transport || "SSH").toUpperCase();
    return tab.beaconName ? `${proto} via ${tab.beaconName}` : proto;
  }
  if (tab.kind === "pty") {
    return [tab.principal, "PTY"].filter(Boolean).join(" · ");
  }
  const transport = formatTransportShort(tab.transport);
  return [tab.principal, transport].filter(Boolean).join(" · ");
}

function isAdminOrPrivilegedPrincipal(principal?: string | null): boolean {
  if (isPrivilegedPrincipal(principal)) {
    return true;
  }
  const leaf = String(principal || "")
    .trim()
    .split(/[\\/]/)
    .pop()
    ?.toLowerCase();
  return leaf === "admin";
}

export function isWorkspaceTabPrivileged(tab: WorkspaceTab): boolean {
  if (tab.kind === "pivot" && tab.target && tab.target.includes("@")) {
    const atIdx = tab.target.lastIndexOf("@");
    const userPart = tab.target.slice(0, atIdx).split(":")[0];
    return isAdminOrPrivilegedPrincipal(userPart);
  }
  return Boolean(tab.privileged) || isAdminOrPrivilegedPrincipal(tab.principal);
}

export function getHostDisplayedTab(
  hostId: string,
  sortedTabs: WorkspaceTab[],
  activeTabId: string | null,
  hostFocusedTab: Record<string, string>
): WorkspaceTab | null {
  if (!sortedTabs || sortedTabs.length === 0) {
    return null;
  }
  const activeHere = activeTabId ? sortedTabs.find((t) => t.id === activeTabId) : undefined;
  if (activeHere) {
    return activeHere;
  }
  const rememberedId = hostFocusedTab[hostId];
  if (rememberedId) {
    const remembered = sortedTabs.find((t) => t.id === rememberedId);
    if (remembered) {
      return remembered;
    }
  }
  return sortedTabs[0];
}

export function buildHostClusters(
  tabs: WorkspaceTab[],
  activeTabId: string | null,
  hostOrder: string[],
  hostFocusedTab: Record<string, string>
): HostClusterGroup[] {
  const byHost = new Map<string, WorkspaceTab[]>();
  const discoveredIds: string[] = [];

  for (const tab of tabs) {
    const hKey = tab.hostId || `shell-host-${tab.shellId}`;
    let list = byHost.get(hKey);
    if (!list) {
      list = [];
      byHost.set(hKey, list);
      discoveredIds.push(hKey);
    }
    list.push(tab);
  }

  const orderedIds: string[] = [];
  for (const id of hostOrder) {
    if (byHost.has(id) && !orderedIds.includes(id)) {
      orderedIds.push(id);
    }
  }
  for (const id of discoveredIds) {
    if (!orderedIds.includes(id)) {
      orderedIds.push(id);
    }
  }

  return orderedIds.map((hostId) => {
    const rawTabs = byHost.get(hostId) || [];
    const sortedTabs = sortHostTabs(rawTabs);
    const displayedTab = getHostDisplayedTab(hostId, sortedTabs, activeTabId, hostFocusedTab) || sortedTabs[0];
    const isActiveCluster = Boolean(activeTabId && sortedTabs.some((t) => t.id === activeTabId));
    const privileged = sortedTabs.some(
      (t) => Boolean(t.privileged) || isPrivilegedPrincipal(t.principal)
    );
    const representative =
      sortedTabs.find((t) => Boolean(t.hostName && t.hostName !== "Loading...")) || sortedTabs[0];

    return {
      hostId,
      hostName: representative?.hostName || hostId,
      hostIp: representative?.hostIp,
      platform: representative?.platform,
      privileged,
      tabs: sortedTabs,
      displayedTab,
      isActiveCluster,
    };
  });
}

export function getWorkspaceTabUri(tab: WorkspaceTab | null | undefined): string {
  if (!tab) {
    return "/shells";
  }
  if (tab.kind === "shell") {
    return `/shells/${tab.shellId}`;
  }
  if (tab.pivotId) {
    return `/shells/${tab.shellId}?pivotId=${tab.pivotId}`;
  }
  return `/shells/${tab.shellId}`;
}

export function createShellTabId(shellId: string | number): string {
  return `shell-${String(shellId)}`;
}

export function createPivotTabId(pivotId: string | number): string {
  return `pivot-${String(pivotId)}`;
}

export function buildShellTabFromGraphShell(shellNode: any): WorkspaceTab | null {
  if (!shellNode?.id) {
    return null;
  }
  const sId = String(shellNode.id);
  const beacon = shellNode.beacon;
  const host = beacon?.host;
  const hostId = host?.id ? String(host.id) : `shell-host-${sId}`;
  const hostName = host?.name || host?.primaryIP || `Host #${hostId}`;
  const principal = beacon?.principal || "";
  const portals = Array.isArray(shellNode.portals) ? shellNode.portals : [];
  const hasOpenPortal = portals.some((p: any) => p && !p.closedAt);
  const beaconOffline = beacon ? !isBeaconOnline(beacon) : false;

  return {
    id: createShellTabId(sId),
    kind: "shell",
    hostId,
    hostName,
    hostIp: host?.primaryIP || host?.externalIP || undefined,
    platform: host?.platform,
    beaconId: beacon?.id ? String(beacon.id) : undefined,
    beaconName: beacon?.name || `Shell #${sId}`,
    principal,
    privileged: isPrivilegedPrincipal(principal),
    transport: formatTransportShort(beacon?.transport),
    shellId: sId,
    portalActive: hasOpenPortal,
    closedAt: shellNode.closedAt || null,
    offline: Boolean(shellNode.closedAt) || beaconOffline,
    createdAt: shellNode.createdAt,
  };
}

export function buildPivotTabFromGraphPivot(
  pivot: {
    id: string | number;
    kind?: string;
    destination?: string;
    closedAt?: string | null;
    createdAt?: string;
  },
  context: {
    shellId: string;
    hostId: string;
    hostName: string;
    hostIp?: string;
    platform?: string;
    beaconId?: string;
    beaconName: string;
    principal?: string;
    privileged?: boolean;
    customTitle?: string;
  }
): WorkspaceTab {
  const pid = String(pivot.id);
  const isPty = String(pivot.kind || "").toLowerCase() === "pty";
  const dest = pivot.destination || (isPty ? "PTY" : "SSH");
  return {
    id: createPivotTabId(pid),
    kind: isPty ? "pty" : "pivot",
    hostId: context.hostId,
    hostName: context.hostName,
    hostIp: context.hostIp,
    platform: context.platform,
    beaconId: context.beaconId,
    beaconName: context.beaconName || (isPty ? "PTY" : dest),
    principal: context.principal,
    privileged: Boolean(context.privileged) || isPrivilegedPrincipal(context.principal),
    transport: isPty ? "PTY" : "SSH",
    shellId: context.shellId,
    pivotId: pid,
    target: isPty ? "PTY" : dest,
    customTitle: context.customTitle,
    portalActive: !pivot.closedAt,
    closedAt: pivot.closedAt || null,
    offline: Boolean(pivot.closedAt),
    createdAt: pivot.createdAt,
  };
}

export function buildLauncherOptions(
  hosts: KnowledgeHostItem[],
  hostShells: KnowledgeShellItem[]
): LauncherBeaconOption[] {
  const openShellByBeacon = new Map<string, string>();
  for (const s of hostShells) {
    if (!s.closedAt && s.beaconId && !openShellByBeacon.has(String(s.beaconId))) {
      openShellByBeacon.set(String(s.beaconId), String(s.id));
    }
  }

  const options: LauncherBeaconOption[] = [];
  for (const host of hosts) {
    if (!host.hostId && (!host.beacons || host.beacons.length === 0)) {
      continue;
    }
    const hId = String(host.hostId || host.id);
    const beacons = host.beacons || [];
    for (const b of beacons) {
      options.push({
        hostId: hId,
        hostName: host.name || host.primaryIP || hId,
        hostIp: host.primaryIP || host.ipAddress || undefined,
        platform: host.platform,
        beaconId: String(b.id),
        beaconName: b.name,
        principal: b.principal,
        privileged: isPrivilegedPrincipal(b.principal),
        transport: formatTransportShort(b.transport),
        interval: b.interval,
        offline: !b.isOnline,
        existingShellId: openShellByBeacon.get(String(b.id)),
      });
    }
  }

  return options.sort((a, b) => {
    if (a.offline !== b.offline) return a.offline ? 1 : -1;
    if (a.privileged !== b.privileged) return a.privileged ? -1 : 1;
    const hostCmp = a.hostName.localeCompare(b.hostName);
    if (hostCmp !== 0) return hostCmp;
    return a.beaconName.localeCompare(b.beaconName);
  });
}

export function filterActiveWorkspacePivots(
  pivots: ShellPivotItem[],
  shellId?: string
): ShellPivotItem[] {
  return pivots.filter((p) => {
    if (!p?.id || p.closedAt) return false;
    if (shellId && p.shellId && String(p.shellId) !== String(shellId)) return false;
    return hasPivotActivity(p);
  });
}

export function getTargetHostFromTab(tab?: WorkspaceTab | null): string {
  if (!tab) return "";
  if (tab.target) {
    const h = extractPivotTargetHost(tab.target);
    if (h) return h;
  }
  return tab.hostIp || tab.hostName || "";
}

const MISSING_NODE_PATTERN = /could not resolve to a node|node not found|ent:\s*.*\s*not found/i;

export function isMissingNodeError(error: any): boolean {
  if (!error) return false;
  if (typeof error === "string") {
    return MISSING_NODE_PATTERN.test(error);
  }
  if (typeof error.message === "string" && MISSING_NODE_PATTERN.test(error.message)) {
    return true;
  }
  if (Array.isArray(error.graphQLErrors)) {
    return error.graphQLErrors.some(
      (gqlErr: any) => typeof gqlErr?.message === "string" && MISSING_NODE_PATTERN.test(gqlErr.message)
    );
  }
  if (Array.isArray(error.errors)) {
    return error.errors.some(
      (gqlErr: any) => typeof gqlErr?.message === "string" && MISSING_NODE_PATTERN.test(gqlErr.message)
    );
  }
  return false;
}
