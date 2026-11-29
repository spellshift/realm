import {
  extractPivotTargetHost,
  formatPivotTabLabel,
  hasPivotActivity,
  isBeaconOnline,
  isValidIpv4,
  isValidIpv6,
} from "./networkGraphUtils";
import { isPrivilegedPrincipal } from "../../../components/hosts-tree/hostsTreeUtils";
import { getEnumKey } from "../../../utils/utils";
import { SupportedPlatforms, SupportedTransports } from "../../../utils/enums";
import {
  KnowledgeCredentialItem,
  KnowledgeHostItem,
  KnowledgeShellItem,
  ShellPivotItem,
} from "../hooks/useShellData";

export type LauncherActionMode = "shell" | "pty" | "pivot";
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
  existingPortalId?: number;
  hasActiveSession?: boolean;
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
  const openPortalIds = portals
    .filter((p: any) => p && !p.closedAt)
    .map((p: any) => parseInt(p.id, 10))
    .filter((id: number) => !Number.isNaN(id));
  const activePortalId = openPortalIds.length > 0 ? Math.max(...openPortalIds) : undefined;
  const hasOpenPortal = openPortalIds.length > 0;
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
    portalId: activePortalId,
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

interface ActiveSessionHostContext {
  hostIds: Set<string>;
  beaconIds: Set<string>;
  tokens: Set<string>;
}

const normalizeLauncherHostToken = (value?: string | null): string =>
  String(value || "").trim().toLowerCase();

const extractLauncherShortName = (token: string): string => {
  if (!token || !token.includes(".") || /^\d{1,3}(\.\d{1,3}){3}$/.test(token)) {
    return "";
  }
  return token.split(".")[0];
};

function addNormalizedLauncherToken(tokens: Set<string>, raw?: string | null): void {
  const token = normalizeLauncherHostToken(raw);
  if (!token) {
    return;
  }
  tokens.add(token);
  const shortName = extractLauncherShortName(token);
  if (shortName) {
    tokens.add(shortName);
  }
}

export function collectActiveSessionHostContext(
  hostShells: KnowledgeShellItem[] = [],
  pivots: ShellPivotItem[] = []
): ActiveSessionHostContext {
  const hostIds = new Set<string>();
  const beaconIds = new Set<string>();
  const tokens = new Set<string>();
  const shellById = new Map<string, KnowledgeShellItem>();

  for (const s of hostShells) {
    if (!s?.id) continue;
    shellById.set(String(s.id), s);
    if (s.closedAt) continue;
    if (s.hostId) {
      hostIds.add(String(s.hostId));
    }
    if (s.beaconId) {
      beaconIds.add(String(s.beaconId));
    }
    addNormalizedLauncherToken(tokens, s.hostName);
  }

  for (const p of pivots) {
    if (!p || p.closedAt || !hasPivotActivity(p)) continue;
    if (p.hostId) {
      hostIds.add(String(p.hostId));
    }
    addNormalizedLauncherToken(tokens, p.hostName);

    const ownerShell = p.shellId ? shellById.get(String(p.shellId)) : undefined;
    if (ownerShell) {
      if (ownerShell.hostId) {
        hostIds.add(String(ownerShell.hostId));
      }
      if (ownerShell.beaconId) {
        beaconIds.add(String(ownerShell.beaconId));
      }
      addNormalizedLauncherToken(tokens, ownerShell.hostName);
    }

    const isPty = String(p.kind || "").toLowerCase() === "pty";
    if (!isPty) {
      addNormalizedLauncherToken(tokens, extractPivotTargetHost(p.activeTarget));
      addNormalizedLauncherToken(tokens, extractPivotTargetHost(p.destination));
    }
  }

  return { hostIds, beaconIds, tokens };
}

export function doesHostHaveActiveSession(
  host: KnowledgeHostItem,
  ctx: ActiveSessionHostContext
): boolean {
  if (host.hostId && ctx.hostIds.has(String(host.hostId))) {
    return true;
  }
  if (host.id && ctx.hostIds.has(String(host.id))) {
    return true;
  }
  if ((host.beacons || []).some((b) => ctx.beaconIds.has(String(b.id)))) {
    return true;
  }
  const candidates = [
    host.ipAddress,
    host.primaryIP,
    host.externalIP,
    host.name,
    host.hostname,
  ];
  return candidates.some((candidate) => {
    const token = normalizeLauncherHostToken(candidate);
    if (!token) {
      return false;
    }
    if (ctx.tokens.has(token)) {
      return true;
    }
    const shortName = extractLauncherShortName(token);
    return Boolean(shortName && ctx.tokens.has(shortName));
  });
}

export function buildLauncherOptions(
  hosts: KnowledgeHostItem[],
  hostShells: KnowledgeShellItem[],
  pivots: ShellPivotItem[] = []
): LauncherBeaconOption[] {
  const openShellByBeacon = new Map<string, { shellId: string; portalId?: number }>();
  for (const s of hostShells) {
    if (s.closedAt || !s.beaconId) continue;
    const bKey = String(s.beaconId);
    const sPortalId =
      typeof s.portalId === "number" && s.portalId > 0 ? s.portalId : undefined;
    const existing = openShellByBeacon.get(bKey);
    if (!existing || (!existing.portalId && sPortalId)) {
      openShellByBeacon.set(bKey, {
        shellId: String(s.id),
        portalId: sPortalId,
      });
    }
  }

  const activeCtx = collectActiveSessionHostContext(hostShells, pivots);

  const options: LauncherBeaconOption[] = [];
  for (const host of hosts) {
    if (!host.hostId && (!host.beacons || host.beacons.length === 0)) {
      continue;
    }
    const hId = String(host.hostId || host.id);
    const hostActive = doesHostHaveActiveSession(host, activeCtx);
    const beacons = host.beacons || [];
    for (const b of beacons) {
      const openShell = openShellByBeacon.get(String(b.id));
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
        existingShellId: openShell?.shellId,
        existingPortalId: openShell?.portalId,
        hasActiveSession: hostActive || Boolean(openShell),
      });
    }
  }

  return options.sort((a, b) => {
    if (Boolean(a.hasActiveSession) !== Boolean(b.hasActiveSession)) {
      return a.hasActiveSession ? -1 : 1;
    }
    if (a.offline !== b.offline) return a.offline ? 1 : -1;
    if (Boolean(a.existingShellId) !== Boolean(b.existingShellId)) {
      return a.existingShellId ? -1 : 1;
    }
    if (a.privileged !== b.privileged) return a.privileged ? -1 : 1;
    const hostCmp = a.hostName.localeCompare(b.hostName);
    if (hostCmp !== 0) return hostCmp;
    return a.beaconName.localeCompare(b.beaconName);
  });
}

export function hostHasActiveBeacon(host: KnowledgeHostItem): boolean {
  if (host.hasOnlineBeacon) {
    return true;
  }
  return Boolean((host.beacons || []).some((b) => b.isOnline));
}

export function buildLauncherPivotHosts(
  hosts: KnowledgeHostItem[],
  hostShells: KnowledgeShellItem[] = [],
  pivots: ShellPivotItem[] = []
): KnowledgeHostItem[] {
  const activeCtx = collectActiveSessionHostContext(hostShells, pivots);
  return [...hosts].sort((a, b) => {
    const aActive = doesHostHaveActiveSession(a, activeCtx);
    const bActive = doesHostHaveActiveSession(b, activeCtx);
    if (aActive !== bActive) {
      return aActive ? -1 : 1;
    }
    const aHasCredsOrPorts =
      (a.credentials?.length || 0) > 0 || (a.openPorts?.length || 0) > 0;
    const bHasCredsOrPorts =
      (b.credentials?.length || 0) > 0 || (b.openPorts?.length || 0) > 0;
    if (aHasCredsOrPorts !== bHasCredsOrPorts) {
      return aHasCredsOrPorts ? -1 : 1;
    }
    if (Boolean(a.sameSubnet) !== Boolean(b.sameSubnet)) {
      return a.sameSubnet ? -1 : 1;
    }
    return (a.name || a.ipAddress || a.primaryIP || a.id).localeCompare(
      b.name || b.ipAddress || b.primaryIP || b.id
    );
  });
}

export function buildPivotPrefillForHost(
  host: KnowledgeHostItem,
  credentials: KnowledgeCredentialItem[] = []
): { target: string; credentialId?: string; hostId: string } {
  const hostAddr = (
    host.ipAddress ||
    host.primaryIP ||
    host.externalIP ||
    host.hostname ||
    host.name ||
    ""
  ).trim();
  const ports = host.openPorts || [];
  const defaultPort = ports.includes(22) || ports.length === 0 ? 22 : ports[0];

  const byId = new Map<string, KnowledgeCredentialItem>();
  for (const c of host.credentials || []) {
    if (c?.id) byId.set(String(c.id), c);
  }
  for (const c of credentials) {
    if (c?.id && !byId.has(String(c.id))) {
      byId.set(String(c.id), c);
    }
  }

  const hostIps = new Set(
    [host.ipAddress, host.primaryIP, host.externalIP]
      .filter(Boolean)
      .map((ip) => String(ip).trim())
  );
  const hostNames = new Set(
    [host.name, host.hostname]
      .filter(Boolean)
      .map((n) => String(n).trim().toLowerCase())
  );
  const hostCredIds = new Set(
    (host.credentials || []).map((hc) => String(hc.id))
  );

  const matchingCreds = Array.from(byId.values())
    .filter((cred) => {
      if (host.hostId && cred.hostId && String(cred.hostId) === String(host.hostId)) {
        return true;
      }
      if (cred.hostId && String(cred.hostId) === String(host.id)) {
        return true;
      }
      if (hostCredIds.has(String(cred.id))) {
        return true;
      }
      if (cred.hostPrimaryIP && hostIps.has(String(cred.hostPrimaryIP).trim())) {
        return true;
      }
      if (cred.hostName && hostNames.has(String(cred.hostName).trim().toLowerCase())) {
        return true;
      }
      return false;
    })
    .sort((a, b) => {
      const aPriv = isPrivilegedPrincipal(a.principal);
      const bPriv = isPrivilegedPrincipal(b.principal);
      if (aPriv !== bPriv) return aPriv ? -1 : 1;
      const aKey = String(a.kind || "").toUpperCase().includes("SSH_KEY");
      const bKey = String(b.kind || "").toUpperCase().includes("SSH_KEY");
      if (aKey !== bKey) return aKey ? -1 : 1;
      return (a.principal || "").localeCompare(b.principal || "");
    });

  const bestCred = matchingCreds[0];
  let target = "";
  if (bestCred?.principal && hostAddr) {
    target = `${bestCred.principal}@${hostAddr}:${defaultPort}`;
  } else if (hostAddr) {
    target = `${hostAddr}:${defaultPort}`;
  } else if (bestCred?.principal) {
    target = `${bestCred.principal}@`;
  }

  return {
    target,
    credentialId: bestCred ? String(bestCred.id) : undefined,
    hostId: host.id,
  };
}

export interface NetworkHostDraft {
  kind: "ip" | "hostname";
  rawQuery: string;
  ipAddress: string;
  name: string;
  openPorts: number[];
}

export { isValidIpv4, isValidIpv6 };

export function parseNetworkHostDraftFromQuery(rawQuery: string): NetworkHostDraft {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return {
      kind: "hostname",
      rawQuery: "",
      ipAddress: "",
      name: "",
      openPorts: [],
    };
  }

  let hostPart = trimmed;
  const openPorts: number[] = [];

  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx > 1) {
      hostPart = trimmed.slice(1, closeIdx);
      const after = trimmed.slice(closeIdx + 1);
      if (after.startsWith(":")) {
        const portNum = Number(after.slice(1));
        if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
          openPorts.push(portNum);
        }
      }
    }
  } else {
    const firstColon = trimmed.indexOf(":");
    const lastColon = trimmed.lastIndexOf(":");
    if (firstColon > 0 && firstColon === lastColon) {
      const portNum = Number(trimmed.slice(lastColon + 1));
      if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
        hostPart = trimmed.slice(0, lastColon);
        openPorts.push(portNum);
      }
    }
  }

  if (isValidIpv4(hostPart) || isValidIpv6(hostPart)) {
    return {
      kind: "ip",
      rawQuery: trimmed,
      ipAddress: hostPart.replace(/^\[|\]$/g, ""),
      name: "",
      openPorts,
    };
  }

  return {
    kind: "hostname",
    rawQuery: trimmed,
    ipAddress: "",
    name: hostPart,
    openPorts,
  };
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
