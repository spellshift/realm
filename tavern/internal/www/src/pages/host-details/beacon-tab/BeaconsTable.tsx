import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { formatDistance } from "date-fns";
import Badge from "../../../components/tavern-base-ui/badge/Badge";
import Button from "../../../components/tavern-base-ui/button/Button";
import { VirtualizedTable } from "../../../components/tavern-base-ui/virtualized-table/VirtualizedTable";
import { VirtualizedTableColumn } from "../../../components/tavern-base-ui/virtualized-table/types";
import { GET_BEACON_DETAIL_QUERY } from "./queries";
import { BeaconDetailQueryResponse } from "./types";
import { PrincipalAdminTypes, SupportedTransports } from "../../../utils/enums";
import { BeaconNode } from "../../../utils/interfacesQuery";
import { checkIfBeaconOffline, getEnumKey } from "../../../utils/utils";
import { CreateShellButton } from "../../../components/create-shell-button/CreateShellButton";
import { useCreateQuestModal } from "../../../context/CreateQuestModalContext";

interface BeaconsTableProps {
    beaconIds: string[];
    hasMore?: boolean;
    onLoadMore?: () => void;
    theme?: "light" | "dark";
    showActions?: boolean;
    showHost?: boolean;
    height?: string;
    onBeaconClick?: (beacon: BeaconNode) => void;
}

const BeaconActionsCell = ({ beacon }: { beacon: BeaconNode }) => {
    const { openModal } = useCreateQuestModal();
    const [, setSearchParams] = useSearchParams();
    const isOffline = checkIfBeaconOffline(beacon);
    const id = beacon.id;

    return (
        <div className="flex flex-row justify-end items-center gap-2">
            {!isOffline && (
                <>
                    <CreateShellButton beaconId={id} />
                    <Button
                        buttonStyle={{ color: "gray", size: 'md' }}
                        buttonVariant="ghost"
                        onClick={(e) => {
                            e.stopPropagation();
                            openModal({
                                initialFormData: {
                                    beacons: [id]
                                },
                                onComplete: () => {
                                    setSearchParams({ tab: "tasks" });
                                }
                            });
                        }}>
                        New quest
                    </Button>
                </>
            )}
        </div>
    );
};

export const BeaconsTable = ({
    beaconIds,
    hasMore = false,
    onLoadMore,
    theme = "light",
    showActions = true,
    showHost = false,
    height = "60vh",
    onBeaconClick,
}: BeaconsTableProps) => {
    const isDark = theme === "dark";
    const currentDate = useMemo(() => new Date(), []);
    const principalColors = Object.values(PrincipalAdminTypes);

    const neutralBadgeClass = isDark
        ? "!bg-[#1f2430] !text-gray-300 border border-[#2d3445]"
        : undefined;
    const purpleBadgeClass = isDark
        ? "!bg-purple-500/15 !text-purple-200 border border-purple-500/30"
        : undefined;
    const redBadgeClass = isDark
        ? "!bg-red-500/15 !text-red-300 border border-red-500/30"
        : undefined;
    const skeletonClass = isDark ? "bg-gray-800" : "bg-gray-200";

    const getVariables = useCallback((id: string) => ({ id }), []);

    const extractData = useCallback((response: BeaconDetailQueryResponse): BeaconNode | null => {
        return response?.beacons?.edges?.[0]?.node || null;
    }, []);

    const handleRowClick = useCallback((_id: string, beacon: BeaconNode | null) => {
        if (beacon && onBeaconClick) {
            onBeaconClick(beacon);
        }
    }, [onBeaconClick]);

    const columns: VirtualizedTableColumn<BeaconNode>[] = useMemo(() => {
        const baseColumns: VirtualizedTableColumn<BeaconNode>[] = [
            {
                key: 'name',
                label: 'Beacon',
                width: 'minmax(150px,2fr)',
                render: (beacon) => (
                    <div className="flex items-center min-w-0">
                        <span className="truncate">{beacon.name}</span>
                    </div>
                ),
                renderSkeleton: () => (
                    <div className="flex items-center min-w-0">
                        <div className={`h-4 rounded animate-pulse w-32 ${skeletonClass}`}></div>
                    </div>
                ),
            },
        ];

        if (showHost) {
            baseColumns.push({
                key: 'host',
                label: 'Host',
                width: 'minmax(150px,1.5fr)',
                render: (beacon) => (
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate">{beacon.host?.name || beacon.host?.primaryIP || "-"}</span>
                        {beacon.host?.primaryIP && beacon.host?.name && (
                            <span className="text-xs font-mono truncate text-gray-500">
                                {beacon.host.primaryIP}
                            </span>
                        )}
                    </div>
                ),
                renderSkeleton: () => (
                    <div className="flex items-center min-w-0">
                        <div className={`h-4 rounded animate-pulse w-28 ${skeletonClass}`}></div>
                    </div>
                ),
            });
        }

        baseColumns.push(
            {
                key: 'principal',
                label: 'Principal',
                width: 'minmax(100px,1fr)',
                render: (beacon) => {
                    const principal = beacon.principal;
                    const isPriv = principalColors.indexOf(principal as PrincipalAdminTypes) !== -1;
                    const color = isPriv ? 'purple' : 'gray';
                    return (
                        <div className="flex items-center">
                            <Badge
                                badgeStyle={{ color }}
                                className={isPriv ? purpleBadgeClass : neutralBadgeClass}
                            >
                                {principal}
                            </Badge>
                        </div>
                    );
                },
                renderSkeleton: () => (
                    <div className="flex items-center">
                        <div className={`h-6 rounded animate-pulse w-20 ${skeletonClass}`}></div>
                    </div>
                ),
            },
            {
                key: 'transport',
                label: 'Transport',
                width: 'minmax(80px,1fr)',
                render: (beacon) => {
                    const transport = beacon.transport;
                    if (!transport) {
                        return null;
                    }
                    return (
                        <div className="flex items-center">
                            <Badge className={neutralBadgeClass}>
                                {getEnumKey(SupportedTransports, transport)}
                            </Badge>
                        </div>
                    );
                },
                renderSkeleton: () => (
                    <div className="flex items-center">
                        <div className={`h-6 rounded animate-pulse w-16 ${skeletonClass}`}></div>
                    </div>
                ),
            },
            {
                key: 'status',
                label: 'Status',
                width: 'minmax(80px,1fr)',
                render: (beacon) => {
                    const beaconOffline = checkIfBeaconOffline(beacon);
                    const color = beaconOffline ? "red" : "gray";
                    const text = beaconOffline ? "Offline" : "Online";
                    return (
                        <div className="flex items-center">
                            <Badge
                                badgeStyle={{ color }}
                                className={beaconOffline ? redBadgeClass : neutralBadgeClass}
                            >
                                {text}
                            </Badge>
                        </div>
                    );
                },
                renderSkeleton: () => (
                    <div className="flex items-center">
                        <div className={`h-6 rounded animate-pulse w-16 ${skeletonClass}`}></div>
                    </div>
                ),
            },
            {
                key: 'lastSeenAt',
                label: 'Last callback',
                width: 'minmax(120px,1fr)',
                render: (beacon) => {
                    let formattedLastSeen = 'N/A';
                    if (beacon.lastSeenAt) {
                        try {
                            formattedLastSeen = formatDistance(new Date(beacon.lastSeenAt), currentDate);
                        } catch {
                            formattedLastSeen = 'Invalid date';
                        }
                    }

                    return (
                        <div className="flex items-center min-w-0">
                            <span className="truncate">{formattedLastSeen}</span>
                        </div>
                    );
                },
                renderSkeleton: () => (
                    <div className="flex items-center min-w-0">
                        <div className={`h-4 rounded animate-pulse w-20 ${skeletonClass}`}></div>
                    </div>
                ),
            }
        );

        if (showActions) {
            baseColumns.push({
                key: 'actions',
                label: '',
                width: 'minmax(100px,1fr)',
                render: (beacon) => <BeaconActionsCell beacon={beacon} />,
                renderSkeleton: () => (
                    <div className="flex items-center min-w-0">
                        <div className={`h-8 rounded animate-pulse w-24 ${skeletonClass}`}></div>
                    </div>
                ),
            });
        }

        return baseColumns;
    }, [
        currentDate,
        neutralBadgeClass,
        principalColors,
        purpleBadgeClass,
        redBadgeClass,
        showActions,
        showHost,
        skeletonClass,
    ]);

    return (
        <VirtualizedTable<BeaconNode, BeaconDetailQueryResponse>
            items={beaconIds}
            columns={columns}
            query={GET_BEACON_DETAIL_QUERY}
            getVariables={getVariables}
            extractData={extractData}
            onItemClick={onBeaconClick ? handleRowClick : undefined}
            hasMore={hasMore}
            onLoadMore={onLoadMore}
            estimateRowSize={73}
            overscan={5}
            height={height}
            theme={theme}
        />
    );
};
