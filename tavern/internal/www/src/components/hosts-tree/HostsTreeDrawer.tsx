import React, { useEffect, useMemo, useState } from "react";
import {
    ChevronDown,
    ChevronUp,
    CornerDownRight,
    KeyRound,
    Monitor,
    Network,
    Plus,
    SquareTerminal,
    Terminal,
    User,
    X,
} from "lucide-react";
import PlaceholderUser from "../../assets/PlaceholderUser.png";
import HostPlatformIcon from "../../pages/shell/components/HostPlatformIcon";
import ShellTooltip from "../../pages/shell/components/ShellTooltip";
import CredentialModal from "../../pages/shell/components/graph/CredentialModal";
import HostModal from "../../pages/shell/components/graph/HostModal";
import {
    KnowledgeBeaconItem,
    KnowledgeCredentialItem,
    KnowledgeHostItem,
    KnowledgeShellItem,
    ShellPivotItem,
    ShellTaskItem,
} from "../../pages/shell/hooks/useShellData";
import { formatPivotTabLabel } from "../../pages/shell/utils/networkGraphUtils";
import {
    EMPTY_HOSTS_FILTERS,
    HostsFilterPopover,
    HostsFilterState,
    hasActiveHostFilters,
} from "./HostsFilterPopover";
import {
    BuildHostsTreeParams,
    HostBeaconNode,
    HostTreeNode,
    HostsTreeSections,
    buildHostsTreeSections,
    compareHostTreeNodes,
    dedupePivotsById,
    filterHostsTreeSections,
    groupPivotsByShellId,
    hasPrivilegedHostAccess,
    isBeaconHostNode,
    pickBestBeaconIdForBeacons,
    pickPreferredShell,
} from "./hostsTreeUtils";

export type {
    BuildHostsTreeParams,
    HostBeaconNode,
    HostTreeNode,
    HostsTreeSections,
    HostsFilterState,
};
export { EMPTY_HOSTS_FILTERS, buildHostsTreeSections, filterHostsTreeSections };

export type HostsTreeTheme = "dark" | "light";

interface ThemePalette {
    container: string;
    headerBorder: string;
    headerTitle: string;
    headerIcon: string;
    closeBtn: string;
    addBadgeBg: string;
    cardBadgeBg: string;
    currentCardBadgeBg: string;
    emptyText: string;
    clearFilterBtn: string;
    card: string;
    currentCard: string;
    sectionHeading: string;
    rowHover: string;
    activeRow: string;
    rowTitle: string;
    rowSubtitle: string;
    hostIcon: string;
    networkHostIcon: string;
    branchLine: string;
    shellTag: string;
    ptyTag: string;
    pivotTag: string;
    itemLabel: string;
    itemMeta: string;
    mutedItem: string;
    protocolBadge: string;
    transcriptTag: string;
    expandButton: string;
    avatarRing: string;
    statusOfflineText: string;
    statusOfflineDot: string;
    ptyButtonEnabled: string;
    ptyButtonDisabled: string;
}

const THEME_PALETTES: Record<HostsTreeTheme, ThemePalette> = {
    dark: {
        container: "bg-gray-900 border-gray-800 text-gray-200",
        headerBorder: "border-gray-800",
        headerTitle: "text-gray-100",
        headerIcon: "text-gray-400",
        closeBtn: "text-gray-400 hover:text-white hover:bg-gray-800",
        addBadgeBg: "bg-gray-900 group-hover:bg-gray-800",
        cardBadgeBg: "bg-[#151924]",
        currentCardBadgeBg: "bg-[#151a27]",
        emptyText: "text-gray-400",
        clearFilterBtn: "text-purple-400 hover:text-purple-300",
        card: "rounded-lg border border-[#252d3d] bg-[#151924] px-3 py-2.5 space-y-2 transition-colors hover:border-[#374151] hover:bg-[#191f2d]",
        currentCard:
            "rounded-lg border border-[#252d3d] border-l-2 border-l-purple-400 bg-[#151a27] pl-[11px] pr-3 py-2.5 space-y-2 transition-colors hover:border-[#374151] hover:border-l-purple-400 hover:bg-[#191f2d]",
        sectionHeading: "text-[11px] font-semibold uppercase tracking-wider text-gray-400",
        rowHover: "hover:bg-gray-800/70",
        activeRow: "border border-[#2a3245] border-l-2 border-l-purple-400 bg-[#181e2c] pl-[6px] pr-2",
        rowTitle: "text-gray-100",
        rowSubtitle: "text-gray-400",
        hostIcon: "text-gray-400",
        networkHostIcon: "text-purple-400",
        branchLine: "border-gray-700/80",
        shellTag: "text-purple-400",
        ptyTag: "text-purple-300",
        pivotTag: "text-purple-400",
        itemLabel: "text-gray-200",
        itemMeta: "text-gray-500",
        mutedItem: "text-gray-400",
        protocolBadge: "bg-gray-800 text-gray-300 border border-gray-700/80",
        transcriptTag: "bg-purple-500/15 text-purple-300",
        expandButton: "text-gray-400 hover:text-gray-200 hover:bg-gray-800/60",
        avatarRing: "ring-gray-900",
        statusOfflineText: "text-red-400",
        statusOfflineDot: "bg-red-500",
        ptyButtonEnabled: "text-gray-300 hover:text-white hover:bg-gray-700/80",
        ptyButtonDisabled: "text-gray-600 opacity-50 cursor-not-allowed",
    },
    light: {
        container: "bg-white border-gray-200 text-gray-900",
        headerBorder: "border-gray-200",
        headerTitle: "text-gray-900",
        headerIcon: "text-gray-600",
        closeBtn: "text-gray-500 hover:text-gray-900 hover:bg-gray-100",
        addBadgeBg: "bg-white group-hover:bg-gray-100",
        cardBadgeBg: "bg-gray-50",
        currentCardBadgeBg: "bg-purple-50",
        emptyText: "text-gray-500",
        clearFilterBtn: "text-purple-700 hover:text-purple-800",
        card: "rounded-lg border border-gray-200 bg-gray-50/75 px-3 py-2.5 space-y-2 transition-colors hover:border-gray-300 hover:bg-gray-100/80",
        currentCard:
            "rounded-lg border border-gray-200 border-l-2 border-l-purple-600 bg-purple-50/40 pl-[11px] pr-3 py-2.5 space-y-2 transition-colors hover:border-gray-300 hover:border-l-purple-600",
        sectionHeading: "text-[11px] font-semibold uppercase tracking-wider text-gray-500",
        rowHover: "hover:bg-gray-200/60",
        activeRow: "border border-purple-200 border-l-2 border-l-purple-600 bg-purple-50/70 pl-[6px] pr-2",
        rowTitle: "text-gray-900",
        rowSubtitle: "text-gray-500",
        hostIcon: "text-gray-600",
        networkHostIcon: "text-purple-600",
        branchLine: "border-gray-300",
        shellTag: "text-purple-700",
        ptyTag: "text-purple-700",
        pivotTag: "text-purple-700",
        itemLabel: "text-gray-800",
        itemMeta: "text-gray-500",
        mutedItem: "text-gray-500",
        protocolBadge: "bg-gray-100 text-gray-700 border border-gray-200",
        transcriptTag: "bg-purple-100 text-purple-700",
        expandButton: "text-gray-500 hover:text-gray-800 hover:bg-gray-200/60",
        avatarRing: "ring-white",
        statusOfflineText: "text-red-600",
        statusOfflineDot: "bg-red-500",
        ptyButtonEnabled: "text-gray-600 hover:text-gray-900 hover:bg-gray-200/70",
        ptyButtonDisabled: "text-gray-400 opacity-50 cursor-not-allowed",
    },
};

const ActiveUsersAvatars: React.FC<{
    users?: { id: string; name: string; photoURL?: string }[];
    ringClass: string;
}> = ({ users = [], ringClass }) => {
    if (users.length === 0) {
        return null;
    }

    return (
        <div
            className="flex -space-x-1 overflow-hidden shrink-0"
            data-testid="hosts-tree-shell-avatars"
        >
            {users.slice(0, 3).map((user) => (
                <ShellTooltip key={user.id} label={user.name} placement="top">
                    <img
                        src={user.photoURL || PlaceholderUser}
                        alt={user.name}
                        onError={(e) => {
                            (e.target as HTMLImageElement).src = PlaceholderUser;
                        }}
                        className={`w-4 h-4 rounded-full ring-1 ${ringClass} bg-gray-200 object-cover`}
                    />
                </ShellTooltip>
            ))}
        </div>
    );
};

const HostStatusBadge: React.FC<{
    node: HostTreeNode;
    palette: ThemePalette;
}> = ({ node, palette }) => {
    if (!node.isCurrentHost || node.isOnline) {
        return null;
    }
    return (
        <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-medium shrink-0 ${palette.statusOfflineText}`}
        >
            <span className={`w-1.5 h-1.5 rounded-full ${palette.statusOfflineDot}`} />
            <span>Offline</span>
        </span>
    );
};

const HostRowOpenPtyButton: React.FC<{
    portalOpen: boolean;
    palette: ThemePalette;
    onOpenPty?: () => void;
}> = ({ portalOpen, palette, onOpenPty }) => {
    const tooltipLabel = portalOpen
        ? "Open PTY"
        : "PTY unavailable in async mode, please create a portal first.";
    const buttonClasses = portalOpen ? palette.ptyButtonEnabled : palette.ptyButtonDisabled;

    return (
        <ShellTooltip label={tooltipLabel} placement="top">
            <span className="inline-flex shrink-0">
                <button
                    type="button"
                    data-testid="hosts-tree-open-pty-button"
                    aria-label="Open PTY"
                    disabled={!portalOpen}
                    onClick={() => {
                        if (!portalOpen) {
                            return;
                        }
                        onOpenPty?.();
                    }}
                    className={`p-1 rounded-md transition-colors ${buttonClasses}`}
                >
                    <Terminal className="w-3.5 h-3.5" />
                </button>
            </span>
        </ShellTooltip>
    );
};

const PivotTreeItemRow: React.FC<{
    pivot: ShellPivotItem;
    closed?: boolean;
    isCurrent?: boolean;
    isClosing?: boolean;
    palette: ThemePalette;
    onClick: () => void;
    onClosePivot?: () => void;
}> = ({ pivot, closed = false, isCurrent = false, isClosing = false, palette, onClick, onClosePivot }) => {
    const isPty = String(pivot.kind || "").toLowerCase() === "pty";
    const protocolLabel = String(pivot.kind || "SSH").trim().toUpperCase() || "SSH";
    const label = formatPivotTabLabel({
        type: pivot.kind || "ssh",
        target: pivot.activeTarget || pivot.destination,
        customTitle: pivot.customTitle,
    });
    const customPtyTitle = pivot.customTitle?.trim();
    const displayTarget = isPty
        ? customPtyTitle || "PTY"
        : pivot.destination || pivot.activeTarget || label;
    const showProtocolBadge =
        !isPty || (Boolean(customPtyTitle) && customPtyTitle!.toUpperCase() !== protocolLabel);

    const icon = isPty ? (
        <SquareTerminal
            className={`w-3.5 h-3.5 shrink-0 ${closed ? `opacity-60 ${palette.mutedItem}` : palette.ptyTag}`}
        />
    ) : (
        <CornerDownRight
            className={`w-3.5 h-3.5 shrink-0 ${closed ? `opacity-60 ${palette.mutedItem}` : palette.pivotTag}`}
        />
    );

    const targetClass = closed
        ? `truncate font-mono ${palette.mutedItem}`
        : isPty && !customPtyTitle
          ? `truncate font-semibold ${palette.ptyTag}`
          : `truncate font-mono ${palette.itemLabel}`;

    const content = (
        <span className="flex items-center gap-1.5 min-w-0">
            {icon}
            <span className={targetClass}>{displayTarget}</span>
            {showProtocolBadge && (
                <span
                    data-testid={`hosts-tree-pivot-protocol-${pivot.id}`}
                    className={`inline-flex items-center justify-center leading-none pt-[2.5px] pb-[1.5px] px-1.5 text-[10px] font-medium rounded uppercase shrink-0 ${palette.protocolBadge} ${
                        closed ? "opacity-75" : ""
                    }`}
                >
                    {protocolLabel}
                </span>
            )}
        </span>
    );

    const isActiveRow = !closed && isCurrent;

    if (!closed && onClosePivot) {
        return (
            <div
                data-active={isActiveRow ? "true" : undefined}
                className={`w-full flex items-center justify-between gap-1.5 py-1 rounded-md text-xs transition-colors ${palette.rowHover} ${
                    isActiveRow ? palette.activeRow : "px-2"
                }`}
            >
                <button
                    type="button"
                    data-testid={`hosts-tree-pivot-${pivot.id}`}
                    onClick={onClick}
                    className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
                >
                    {content}
                </button>
                <ShellTooltip label={isPty ? "Close PTY" : "Close pivot"} placement="left">
                    <span className="inline-flex shrink-0">
                        <button
                            type="button"
                            data-testid={`hosts-tree-close-pivot-${pivot.id}`}
                            aria-label={isPty ? "Close PTY" : `Close pivot ${displayTarget}`}
                            disabled={isClosing}
                            onClick={(e) => {
                                e.stopPropagation();
                                onClosePivot();
                            }}
                            className={`p-0.5 rounded transition-colors shrink-0 ${palette.closeBtn} ${
                                isClosing ? "opacity-50 cursor-not-allowed" : ""
                            }`}
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>
                    </span>
                </ShellTooltip>
            </div>
        );
    }

    return (
        <button
            type="button"
            data-testid={closed ? `hosts-tree-closed-pivot-${pivot.id}` : `hosts-tree-pivot-${pivot.id}`}
            data-active={isActiveRow ? "true" : undefined}
            onClick={onClick}
            className={`w-full flex items-center justify-between gap-2 py-1 rounded-md text-left text-xs transition-colors ${palette.rowHover} ${
                isActiveRow ? palette.activeRow : "px-2"
            }`}
        >
            {content}
            {closed && (
                <span className={`inline-flex items-center justify-center leading-none pt-[2px] pb-[1.5px] px-1.5 text-[10px] font-medium rounded shrink-0 ${palette.transcriptTag}`}>
                    Transcript
                </span>
            )}
        </button>
    );
};

const ShellTreeItemRow: React.FC<{
    shell: KnowledgeShellItem;
    closed?: boolean;
    isCurrent?: boolean;
    showPrincipal?: boolean;
    palette: ThemePalette;
    onSelectShell: (shell: KnowledgeShellItem) => void;
}> = ({ shell, closed = false, isCurrent = false, showPrincipal = false, palette, onSelectShell }) => {
    const hasBeaconName = Boolean(shell.beaconName);
    const hasPrincipal = Boolean(shell.beaconPrincipal);
    const primaryLabel = hasBeaconName
        ? shell.beaconName
        : showPrincipal && hasPrincipal
          ? null
          : shell.beaconPrincipal || (closed ? "Closed" : "Active");
    const isActiveRow = !closed && isCurrent;

    return (
        <button
            type="button"
            data-testid={closed ? `hosts-tree-closed-shell-${shell.id}` : `hosts-tree-shell-${shell.id}`}
            data-active={isActiveRow ? "true" : undefined}
            onClick={() => onSelectShell(shell)}
            className={`w-full flex items-center justify-between gap-2 py-1 rounded-md text-left text-xs transition-colors ${palette.rowHover} ${
                isActiveRow ? palette.activeRow : "px-2"
            }`}
        >
            <span className="flex items-center gap-1.5 min-w-0">
                <Terminal
                    className={`w-3.5 h-3.5 shrink-0 ${closed ? `opacity-60 ${palette.mutedItem}` : palette.shellTag}`}
                />
                {primaryLabel && (
                    <span className={`truncate font-mono ${closed ? palette.mutedItem : palette.itemLabel}`}>
                        {primaryLabel}
                    </span>
                )}
                {showPrincipal && hasPrincipal && (
                    <span
                        data-testid={`hosts-tree-shell-principal-${shell.id}`}
                        className={`inline-flex items-center gap-1 min-w-0 truncate ${
                            closed ? palette.mutedItem : palette.rowSubtitle
                        }`}
                    >
                        <User className="w-3 h-3 shrink-0" />
                        <span className="truncate">{shell.beaconPrincipal}</span>
                    </span>
                )}
            </span>
            <span className="flex items-center gap-2 shrink-0">
                <ActiveUsersAvatars users={shell.activeUsers} ringClass={palette.avatarRing} />
                {closed && (
                    <span className={`inline-flex items-center justify-center leading-none pt-[2px] pb-[1.5px] px-1.5 text-[10px] font-medium rounded ${palette.transcriptTag}`}>
                        Transcript
                    </span>
                )}
            </span>
        </button>
    );
};

const ClosedSectionToggle: React.FC<{
    testId: string;
    labelSubject: string;
    count: number;
    isExpanded: boolean;
    onToggle: () => void;
    palette: ThemePalette;
    children: React.ReactNode;
}> = ({ testId, labelSubject, count, isExpanded, onToggle, palette, children }) => {
    if (count === 0) {
        return null;
    }
    return (
        <div className="space-y-1">
            <button
                type="button"
                data-testid={testId}
                aria-expanded={isExpanded}
                aria-label={
                    isExpanded
                        ? `Collapse closed sessions for ${labelSubject}`
                        : `Show ${count} closed sessions for ${labelSubject}`
                }
                onClick={(e) => {
                    e.stopPropagation();
                    onToggle();
                }}
                className={`w-full flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${palette.expandButton}`}
            >
                {isExpanded ? (
                    <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                ) : (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{isExpanded ? `Hide closed (${count})` : `${count} closed`}</span>
            </button>

            {isExpanded && <div className="space-y-1">{children}</div>}
        </div>
    );
};

const useSearchableClosedToggle = (
    hasActiveFilter: boolean,
    hasMatchingClosed: boolean,
    filterResetKey: string
) => {
    const [isExpanded, setIsExpanded] = useState(false);
    const [searchOverride, setSearchOverride] = useState<boolean | null>(null);

    useEffect(() => {
        setSearchOverride(null);
    }, [filterResetKey]);

    const effectiveExpanded =
        hasActiveFilter && hasMatchingClosed ? (searchOverride ?? true) : isExpanded;

    const toggle = () => {
        if (hasActiveFilter && hasMatchingClosed) {
            setSearchOverride((prev) => !(prev ?? true));
            return;
        }
        setIsExpanded((prev) => !prev);
    };

    return { effectiveExpanded, toggle };
};

const HostOverviewCard: React.FC<{
    node: HostTreeNode;
    isNetworkHost?: boolean;
    currentShellId?: string;
    currentPivotId?: string;
    hasActiveFilter: boolean;
    filterResetKey: string;
    showOpenPtyButton?: boolean;
    portalOpen?: boolean;
    closingPivotIds?: string[];
    palette: ThemePalette;
    onOpenPty?: () => void;
    onSelectHost: (node: HostTreeNode) => void;
    onSelectShell: (shell: KnowledgeShellItem) => void;
    onSelectPivot: (pivot: ShellPivotItem, hostNode: HostTreeNode, fallbackShellId?: string) => void;
    onClosePivot?: (pivot: ShellPivotItem) => void;
}> = ({
    node,
    isNetworkHost = false,
    currentShellId,
    currentPivotId,
    hasActiveFilter,
    filterResetKey,
    showOpenPtyButton = false,
    portalOpen = false,
    closingPivotIds = [],
    palette,
    onOpenPty,
    onSelectHost,
    onSelectShell,
    onSelectPivot,
    onClosePivot,
}) => {
    const { effectiveExpanded, toggle } = useSearchableClosedToggle(
        hasActiveFilter,
        Boolean(node.hasMatchingClosed),
        filterResetKey
    );

    const combinedActivePivots = useMemo(
        () => dedupePivotsById([...node.activePivots, ...node.outgoingActivePivots]),
        [node.activePivots, node.outgoingActivePivots]
    );

    const { pivotsByShellId, unmatchedActivePivots } = useMemo(
        () => groupPivotsByShellId(node.activeShells, combinedActivePivots),
        [node.activeShells, combinedActivePivots]
    );

    const orderedActiveShells = useMemo(() => {
        if (node.activeShells.length <= 1) {
            return node.activeShells;
        }
        const isFocusedShell = (shell: KnowledgeShellItem) => {
            if (currentPivotId) {
                const shellPivots = pivotsByShellId.get(String(shell.id)) || [];
                if (shellPivots.some((p) => String(p.id) === String(currentPivotId))) {
                    return true;
                }
            }
            return Boolean(currentShellId && String(shell.id) === String(currentShellId));
        };
        return [...node.activeShells].sort((a, b) => {
            const aFocused = isFocusedShell(a);
            const bFocused = isFocusedShell(b);
            if (aFocused !== bFocused) {
                return aFocused ? -1 : 1;
            }
            return 0;
        });
    }, [node.activeShells, currentShellId, currentPivotId, pivotsByShellId]);

    const orderedUnmatchedActivePivots = useMemo(() => {
        if (!currentPivotId || unmatchedActivePivots.length <= 1) {
            return unmatchedActivePivots;
        }
        return [...unmatchedActivePivots].sort((a, b) => {
            const aFocused = String(a.id) === String(currentPivotId);
            const bFocused = String(b.id) === String(currentPivotId);
            if (aFocused !== bFocused) {
                return aFocused ? -1 : 1;
            }
            return 0;
        });
    }, [unmatchedActivePivots, currentPivotId]);

    const visibleClosedShells = hasActiveFilter ? node.closedShells : [];
    const hostClosedPivots = useMemo(
        () =>
            dedupePivotsById([
                ...node.closedPivots,
                ...node.outgoingClosedPivots,
                ...node.beacons.flatMap((beacon) => beacon.closedPivots),
            ]),
        [node.closedPivots, node.outgoingClosedPivots, node.beacons]
    );
    const closedCount = visibleClosedShells.length + hostClosedPivots.length;
    const showClosedSection =
        closedCount > 0 &&
        (node.isCurrentHost || (hasActiveFilter && Boolean(node.hasMatchingClosed)));

    const hasPrivilegedAccess = useMemo(() => hasPrivilegedHostAccess(node), [node]);

    const hasChildren =
        node.activeShells.length > 0 ||
        combinedActivePivots.length > 0 ||
        showClosedSection;

    const badgeBgClass = node.isCurrentHost ? palette.currentCardBadgeBg : palette.cardBadgeBg;

    const hostIcon = (
        <HostPlatformIcon
            platform={node.sourceHost?.platform}
            privileged={hasPrivilegedAccess}
            badgeBgClass={badgeBgClass}
        />
    );

    return (
        <div
            data-testid={`hosts-tree-host-${node.key}`}
            data-host-kind={isNetworkHost ? "network-host" : "beacon-host"}
            data-current-host={node.isCurrentHost ? "true" : undefined}
            className={node.isCurrentHost ? palette.currentCard : palette.card}
        >
            <div className="w-full flex items-center justify-between gap-2">
                <button
                    type="button"
                    onClick={() => onSelectHost(node)}
                    className={`flex items-center gap-2 min-w-0 flex-1 text-left px-1 py-0.5 rounded-md transition-colors ${palette.rowHover}`}
                >
                    {hostIcon}
                    <span className={`text-xs font-semibold truncate ${palette.rowTitle}`}>
                        {node.name}
                    </span>
                </button>
                {(showOpenPtyButton || (node.isCurrentHost && !node.isOnline)) && (
                    <div className="flex items-center gap-1.5 shrink-0">
                        <HostStatusBadge node={node} palette={palette} />
                        {showOpenPtyButton && (
                            <HostRowOpenPtyButton
                                portalOpen={portalOpen}
                                palette={palette}
                                onOpenPty={onOpenPty}
                            />
                        )}
                    </div>
                )}
            </div>

            {hasChildren && (
                <div
                    className={`ml-3 pl-2.5 border-l ${palette.branchLine} space-y-1.5`}
                >
                    {orderedActiveShells.map((shell) => {
                        const rawShellPivots = pivotsByShellId.get(String(shell.id)) || [];
                        const shellPivots =
                            currentPivotId && rawShellPivots.length > 1
                                ? [...rawShellPivots].sort((a, b) => {
                                      const aFocused = String(a.id) === String(currentPivotId);
                                      const bFocused = String(b.id) === String(currentPivotId);
                                      return aFocused === bFocused ? 0 : aFocused ? -1 : 1;
                                  })
                                : rawShellPivots;
                        const hasFocusedChildPivot = Boolean(
                            currentPivotId &&
                                shellPivots.some((p) => String(p.id) === String(currentPivotId))
                        );
                        return (
                            <div key={`shell-${shell.id}`} className="space-y-1">
                                <ShellTreeItemRow
                                    shell={shell}
                                    isCurrent={Boolean(
                                        !hasFocusedChildPivot &&
                                            !currentPivotId &&
                                            currentShellId &&
                                            String(shell.id) === String(currentShellId)
                                    )}
                                    showPrincipal={true}
                                    palette={palette}
                                    onSelectShell={onSelectShell}
                                />
                                {shellPivots.length > 0 && (
                                    <div
                                        data-testid={`hosts-tree-shell-pivots-${shell.id}`}
                                        className={`ml-3 pl-2.5 border-l ${palette.branchLine} space-y-1`}
                                    >
                                        {shellPivots.map((pivot) => (
                                            <PivotTreeItemRow
                                                key={`pivot-${pivot.id}`}
                                                pivot={pivot}
                                                isCurrent={Boolean(
                                                    currentPivotId &&
                                                        String(pivot.id) === String(currentPivotId)
                                                )}
                                                isClosing={closingPivotIds.includes(String(pivot.id))}
                                                palette={palette}
                                                onClick={() =>
                                                    onSelectPivot(pivot, node, String(shell.id))
                                                }
                                                onClosePivot={
                                                    onClosePivot ? () => onClosePivot(pivot) : undefined
                                                }
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>
                        );
                    })}

                    {orderedUnmatchedActivePivots.map((pivot) => (
                        <PivotTreeItemRow
                            key={`pivot-${pivot.id}`}
                            pivot={pivot}
                            isCurrent={Boolean(
                                currentPivotId && String(pivot.id) === String(currentPivotId)
                            )}
                            isClosing={closingPivotIds.includes(String(pivot.id))}
                            palette={palette}
                            onClick={() => onSelectPivot(pivot, node)}
                            onClosePivot={onClosePivot ? () => onClosePivot(pivot) : undefined}
                        />
                    ))}

                    {showClosedSection && (
                        <ClosedSectionToggle
                            testId={`hosts-tree-toggle-closed-${node.key}`}
                            labelSubject={node.name}
                            count={closedCount}
                            isExpanded={effectiveExpanded}
                            onToggle={toggle}
                            palette={palette}
                        >
                            {visibleClosedShells.map((shell) => (
                                <ShellTreeItemRow
                                    key={`closed-shell-${shell.id}`}
                                    shell={shell}
                                    closed
                                    showPrincipal={true}
                                    palette={palette}
                                    onSelectShell={onSelectShell}
                                />
                            ))}
                            {hostClosedPivots.map((pivot) => (
                                <PivotTreeItemRow
                                    key={`closed-pivot-${pivot.id}`}
                                    pivot={pivot}
                                    closed
                                    palette={palette}
                                    onClick={() => onSelectPivot(pivot, node)}
                                />
                            ))}
                        </ClosedSectionToggle>
                    )}
                </div>
            )}
        </div>
    );
};

const HostsTreeHeader: React.FC<{
    palette: ThemePalette;
    onClose?: () => void;
}> = ({ palette, onClose }) => (
    <div
        className={`px-3 py-2 border-b ${palette.headerBorder} flex items-center justify-between gap-2 shrink-0`}
    >
        <div
            data-testid="hosts-tree-header-title"
            className={`inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider min-w-0 ${palette.headerTitle}`}
        >
            <Network className={`w-4 h-4 shrink-0 ${palette.headerIcon}`} />
            <span>Access</span>
        </div>
        {onClose && (
            <ShellTooltip label="Close access drawer" placement="bottom">
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close access drawer"
                    className={`p-1 rounded-md transition-colors shrink-0 ${palette.closeBtn}`}
                >
                    <X className="w-4 h-4" />
                </button>
            </ShellTooltip>
        )}
    </div>
);

export interface CreateShellForHostRequest {
    hostId?: string;
    hostName?: string;
    beaconId?: string;
}

export interface HostsTreeViewProps {
    theme?: HostsTreeTheme;
    hosts: KnowledgeHostItem[];
    shells: KnowledgeShellItem[];
    pivots: ShellPivotItem[];
    currentHostBeacons?: KnowledgeBeaconItem[];
    shellTasks?: ShellTaskItem[];
    currentHostId?: string;
    currentHostName?: string;
    currentHostIp?: string;
    currentShellId?: string;
    currentPivotId?: string;
    currentUserId?: string;
    currentUserName?: string;
    portalOpen?: boolean;
    onOpenPty?: () => void;
    onSelectShell?: (shellId: string) => void;
    onCreateShellForHost?: (request: CreateShellForHostRequest) => void;
    onSelectPivot?: (pivot: ShellPivotItem, targetShellId?: string) => void;
    onClosePivot?: (pivot: ShellPivotItem) => void;
    closingPivotIds?: string[];
    onOpenSshWithTarget?: (target: string) => void;
    onAddHost?: () => void;
    onAddCredential?: () => void;
    onClose?: () => void;
    showHeader?: boolean;
    className?: string;
}

export const HostsTreeView: React.FC<HostsTreeViewProps> = ({
    theme = "dark",
    hosts,
    shells,
    pivots,
    currentHostBeacons = [],
    shellTasks = [],
    currentHostId,
    currentHostName,
    currentHostIp,
    currentShellId,
    currentPivotId,
    currentUserId,
    currentUserName,
    portalOpen = false,
    onOpenPty,
    onSelectShell,
    onCreateShellForHost,
    onSelectPivot,
    onClosePivot,
    closingPivotIds = [],
    onOpenSshWithTarget,
    onAddHost,
    onAddCredential,
    onClose,
    showHeader = true,
    className = "",
}) => {
    const palette = THEME_PALETTES[theme];
    const [filters, setFilters] = useState<HostsFilterState>(EMPTY_HOSTS_FILTERS);
    const hasActiveFilter = hasActiveHostFilters(filters);
    const filterResetKey = `${filters.quickSearch || ""}|${filters.name}|${filters.ip}|${filters.input}|${filters.output}`;

    const sections = useMemo(
        () =>
            buildHostsTreeSections({
                hosts,
                shells,
                pivots,
                currentHostBeacons,
                currentHostId,
                currentHostName,
                currentHostIp,
                currentShellId,
            }),
        [
            hosts,
            shells,
            pivots,
            currentHostBeacons,
            currentHostId,
            currentHostName,
            currentHostIp,
            currentShellId,
        ]
    );

    const currentHostHasActivePty = useMemo(
        () =>
            Boolean(
                sections.currentHostNode?.activePivots.some(
                    (pivot) =>
                        String(pivot.kind || "").toLowerCase() === "pty" && !pivot.closedAt
                )
            ),
        [sections.currentHostNode]
    );

    const filteredSections = useMemo(
        () => filterHostsTreeSections(sections, filters, shellTasks),
        [sections, filters, shellTasks]
    );

    const overviewOtherHosts = useMemo(() => {
        const seen = new Set<string>();
        const combined: HostTreeNode[] = [];
        for (const list of [
            filteredSections.activePivotHosts,
            filteredSections.hiddenOtherHosts,
            filteredSections.availablePivotHosts,
        ]) {
            for (const node of list) {
                if (seen.has(node.key)) {
                    continue;
                }
                seen.add(node.key);
                combined.push(node);
            }
        }
        return combined.sort((a, b) =>
            compareHostTreeNodes(a, b, currentUserId, currentUserName)
        );
    }, [
        filteredSections.activePivotHosts,
        filteredSections.hiddenOtherHosts,
        filteredSections.availablePivotHosts,
        currentUserId,
        currentUserName,
    ]);

    const { beaconHostNodes, networkHostNodes } = useMemo(() => {
        const beaconHosts: HostTreeNode[] = [];
        const netHosts: HostTreeNode[] = [];

        if (filteredSections.currentHostNode) {
            if (isBeaconHostNode(filteredSections.currentHostNode)) {
                beaconHosts.push(filteredSections.currentHostNode);
            } else {
                netHosts.push(filteredSections.currentHostNode);
            }
        }

        for (const node of overviewOtherHosts) {
            if (isBeaconHostNode(node)) {
                beaconHosts.push(node);
            } else {
                netHosts.push(node);
            }
        }

        return { beaconHostNodes: beaconHosts, networkHostNodes: netHosts };
    }, [filteredSections.currentHostNode, overviewOtherHosts]);

    const unfilteredHostDataByKey = useMemo(() => {
        const map = new Map<
            string,
            {
                beacons: HostBeaconNode[];
                activeShells: KnowledgeShellItem[];
                closedShells: KnowledgeShellItem[];
            }
        >();
        const register = (node: HostTreeNode | null) => {
            if (!node) return;
            map.set(node.key, {
                beacons: node.beacons,
                activeShells: node.activeShells,
                closedShells: node.closedShells,
            });
        };
        register(sections.currentHostNode);
        for (const node of sections.activePivotHosts) register(node);
        for (const node of sections.hiddenOtherHosts) register(node);
        for (const node of sections.availablePivotHosts) register(node);
        return map;
    }, [sections]);

    const handleSelectShell = (shell: KnowledgeShellItem) => {
        onSelectShell?.(String(shell.id));
    };

    const handleSelectPivot = (
        pivot: ShellPivotItem,
        hostNode: HostTreeNode,
        explicitFallbackShellId?: string
    ) => {
        const hostShellId = hostNode.activeShells[0]?.id || hostNode.closedShells[0]?.id;
        const targetShellId =
            pivot.shellId ||
            explicitFallbackShellId ||
            (!hostNode.isCurrentHost && hostShellId ? String(hostShellId) : undefined);
        onSelectPivot?.(pivot, targetShellId);
    };

    const handleSelectAvailableHost = (hostNode: HostTreeNode) => {
        const targetAddr = hostNode.ip || hostNode.name;
        if (!targetAddr || !onOpenSshWithTarget) {
            return;
        }
        const ports = hostNode.sourceHost?.openPorts || [];
        const defaultPort = ports.includes(22) || ports.length === 0 ? 22 : ports[0];
        onOpenSshWithTarget(`${targetAddr}:${defaultPort}`);
    };

    const handleNavigateToBeaconOrCreate = (
        hostNode: HostTreeNode,
        beaconId: string,
        beaconShells: KnowledgeShellItem[]
    ): boolean => {
        const targetShell = pickPreferredShell(beaconShells, currentUserId, currentUserName);
        if (targetShell) {
            onSelectShell?.(String(targetShell.id));
            return true;
        }
        if (onCreateShellForHost) {
            onCreateShellForHost({
                hostId: hostNode.hostId,
                hostName: hostNode.name,
                beaconId,
            });
            return true;
        }
        return false;
    };

    const handleSelectOverviewHost = (node: HostTreeNode) => {
        const unfiltered = unfilteredHostDataByKey.get(node.key);
        const candidateBeacons = unfiltered?.beacons || node.beacons;
        const candidateShells = unfiltered?.activeShells || node.activeShells;
        const bestBeaconId =
            pickBestBeaconIdForBeacons(candidateBeacons) || node.sourceHost?.primaryBeaconId;

        if (bestBeaconId) {
            const bestBeaconShells = candidateShells.filter(
                (s) => String(s.beaconId) === String(bestBeaconId)
            );
            if (handleNavigateToBeaconOrCreate(node, bestBeaconId, bestBeaconShells)) {
                return;
            }
        }

        const fallbackShell = pickPreferredShell(candidateShells, currentUserId, currentUserName);
        if (fallbackShell) {
            onSelectShell?.(String(fallbackShell.id));
            return;
        }
        const fallbackPivot = node.activePivots[0] || node.outgoingActivePivots[0];
        if (fallbackPivot) {
            handleSelectPivot(fallbackPivot, node);
            return;
        }
        handleSelectAvailableHost(node);
    };

    return (
        <div
            data-testid="hosts-tree-view"
            data-theme={theme}
            className={`flex flex-col h-full min-h-0 select-none ${palette.container} ${className}`}
        >
            {showHeader && <HostsTreeHeader palette={palette} onClose={onClose} />}

            <HostsFilterPopover
                theme={theme}
                filters={filters}
                onChange={setFilters}
                onClear={() => setFilters(EMPTY_HOSTS_FILTERS)}
            />

            <div className="flex-1 min-h-0 flex flex-col">
                <section
                    data-testid="hosts-tree-beacon-hosts-section"
                    className="flex-1 basis-0 min-h-0 flex flex-col"
                >
                    <div className="px-3 pt-2.5 pb-1.5 shrink-0 flex items-center gap-1.5">
                        <Monitor className={`w-3.5 h-3.5 ${palette.hostIcon}`} />
                        <span className={palette.sectionHeading}>Hosts</span>
                    </div>
                    <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-2.5 space-y-2.5 select-text shell-scrollbar">
                        {beaconHostNodes.length > 0 ? (
                            beaconHostNodes.map((node) => (
                                <HostOverviewCard
                                    key={node.key}
                                    node={node}
                                    isNetworkHost={false}
                                    currentShellId={currentShellId}
                                    currentPivotId={currentPivotId}
                                    hasActiveFilter={hasActiveFilter}
                                    filterResetKey={filterResetKey}
                                    showOpenPtyButton={
                                        node.isCurrentHost && !currentHostHasActivePty
                                    }
                                    portalOpen={portalOpen}
                                    closingPivotIds={closingPivotIds}
                                    palette={palette}
                                    onOpenPty={onOpenPty}
                                    onSelectHost={handleSelectOverviewHost}
                                    onSelectShell={handleSelectShell}
                                    onSelectPivot={handleSelectPivot}
                                    onClosePivot={onClosePivot}
                                />
                            ))
                        ) : (
                            <div
                                data-testid={
                                    hasActiveFilter && networkHostNodes.length === 0
                                        ? "hosts-tree-empty-search"
                                        : undefined
                                }
                                className={`py-6 px-2 text-center text-xs space-y-2 ${palette.emptyText}`}
                            >
                                <p>
                                    {hasActiveFilter
                                        ? "No matching hosts."
                                        : "No hosts with beacons."}
                                </p>
                                {hasActiveFilter && networkHostNodes.length === 0 && (
                                    <button
                                        type="button"
                                        onClick={() => setFilters(EMPTY_HOSTS_FILTERS)}
                                        className={`text-xs font-medium underline ${palette.clearFilterBtn}`}
                                    >
                                        Clear filter
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </section>

                <section
                    data-testid="hosts-tree-network-hosts-section"
                    className={`flex-1 basis-0 min-h-0 flex flex-col border-t ${palette.headerBorder}`}
                >
                    <div className="px-3 pt-2.5 pb-1.5 shrink-0 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                            <CornerDownRight className={`w-3.5 h-3.5 ${palette.networkHostIcon}`} />
                            <span className={palette.sectionHeading}>Discovered Hosts</span>
                        </div>
                        {(onAddHost || onAddCredential) && (
                            <div className="flex items-center gap-1 shrink-0">
                                {onAddHost && (
                                    <ShellTooltip label="New Host" placement="top">
                                        <button
                                            type="button"
                                            onClick={onAddHost}
                                            data-testid="hosts-tree-add-button"
                                            aria-label="New Host"
                                            className={`group inline-flex items-center justify-center p-1 rounded-md transition-colors ${palette.closeBtn}`}
                                        >
                                            <span className="relative inline-flex items-center justify-center">
                                                <Monitor className="w-4 h-4" />
                                                <Plus
                                                    data-testid="hosts-tree-add-plus-icon"
                                                    className={`w-2.5 h-2.5 absolute -top-1 -right-1 ${palette.addBadgeBg} rounded-full stroke-[2.5] transition-colors`}
                                                />
                                            </span>
                                        </button>
                                    </ShellTooltip>
                                )}
                                {onAddCredential && (
                                    <ShellTooltip label="New Credential" placement="top">
                                        <button
                                            type="button"
                                            onClick={onAddCredential}
                                            data-testid="hosts-tree-add-credential-button"
                                            aria-label="New Credential"
                                            className={`group inline-flex items-center justify-center p-1 rounded-md transition-colors ${palette.closeBtn}`}
                                        >
                                            <span className="relative inline-flex items-center justify-center">
                                                <KeyRound className="w-4 h-4" />
                                                <Plus
                                                    data-testid="hosts-tree-add-credential-plus-icon"
                                                    className={`w-2.5 h-2.5 absolute -top-1 -right-1 ${palette.addBadgeBg} rounded-full stroke-[2.5] transition-colors`}
                                                />
                                            </span>
                                        </button>
                                    </ShellTooltip>
                                )}
                            </div>
                        )}
                    </div>
                    <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-2.5 space-y-2.5 select-text shell-scrollbar">
                        {networkHostNodes.length > 0 ? (
                            networkHostNodes.map((node) => (
                                <HostOverviewCard
                                    key={node.key}
                                    node={node}
                                    isNetworkHost={true}
                                    currentShellId={currentShellId}
                                    currentPivotId={currentPivotId}
                                    hasActiveFilter={hasActiveFilter}
                                    filterResetKey={filterResetKey}
                                    closingPivotIds={closingPivotIds}
                                    palette={palette}
                                    onSelectHost={handleSelectOverviewHost}
                                    onSelectShell={handleSelectShell}
                                    onSelectPivot={handleSelectPivot}
                                    onClosePivot={onClosePivot}
                                />
                            ))
                        ) : (
                            <div
                                className={`py-6 px-2 text-center text-xs ${palette.emptyText}`}
                            >
                                <p>
                                    {hasActiveFilter
                                        ? "No matching discovered hosts."
                                        : "No discovered hosts yet."}
                                </p>
                            </div>
                        )}
                    </div>
                </section>
            </div>
        </div>
    );
};

export interface HostsTreeDrawerProps
    extends Omit<HostsTreeViewProps, "showHeader"> {
    isOpen: boolean;
    onClose: () => void;
    availableCredentials?: KnowledgeCredentialItem[];
    onHostSaved?: (savedHost: KnowledgeHostItem, mode: "create" | "edit") => void;
    onCredentialCreated?: (
        credential: KnowledgeCredentialItem,
        targetHostId?: string
    ) => void;
    onAddHost?: () => void;
    onAddCredential?: () => void;
}

export const HostsTreeDrawer: React.FC<HostsTreeDrawerProps> = ({
    isOpen,
    onClose,
    theme = "dark",
    availableCredentials = [],
    onHostSaved,
    onCredentialCreated,
    onAddHost,
    onAddCredential,
    ...treeProps
}) => {
    const [hostModalOpen, setHostModalOpen] = useState(false);
    const [credentialModalOpen, setCredentialModalOpen] = useState(false);

    if (!isOpen) {
        return null;
    }

    const borderSide = theme === "light" ? "border-gray-200" : "border-gray-800";

    return (
        <aside
            data-testid="shell-hosts-drawer"
            aria-label="Access drawer"
            className={`w-full md:w-96 max-w-full border-l ${borderSide} flex flex-col h-full z-20 shrink-0`}
        >
            <HostsTreeView
                {...treeProps}
                theme={theme}
                onClose={onClose}
                onAddHost={onAddHost || (() => setHostModalOpen(true))}
                onAddCredential={onAddCredential || (() => setCredentialModalOpen(true))}
                showHeader={true}
            />
            {hostModalOpen && (
                <HostModal
                    isOpen={hostModalOpen}
                    onClose={() => setHostModalOpen(false)}
                    initialHost={null}
                    availableCredentials={availableCredentials}
                    onHostSaved={(savedHost, mode) => {
                        onHostSaved?.(savedHost, mode);
                    }}
                    onCredentialCreated={onCredentialCreated}
                />
            )}
            {credentialModalOpen && (
                <CredentialModal
                    isOpen={credentialModalOpen}
                    onClose={() => setCredentialModalOpen(false)}
                    currentHostId={treeProps.currentHostId}
                    currentHostName={treeProps.currentHostName}
                    currentHostIp={treeProps.currentHostIp}
                    hosts={treeProps.hosts}
                    onCredentialCreated={(createdCred, targetHostId) => {
                        onCredentialCreated?.(createdCred, targetHostId);
                    }}
                />
            )}
        </aside>
    );
};

export default HostsTreeDrawer;
