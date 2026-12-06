import { useMemo, useState } from "react";
import moment from "moment";
import { useQuery } from "@apollo/client";
import { TIME_RANGE_CONFIG, TimeRange, computeTimeWindow } from "../utils/timeRange";
import { GET_USER_ACTIVITY_CHART } from "./queries";
import { GetUserActivityChartResponse, UserActivityQuestNode } from "./types";
import { buildUserActivityChart } from "./transform";
import { computeVisibleBounds } from "./visibleBounds";

export type UserActivityRange = TimeRange | "all";

// "All" goes last/broadest-looking in the tab order, but is the default
// selection so the chart opens showing the full history instead of a narrow
// 30-day slice.
export const USER_ACTIVITY_RANGES: UserActivityRange[] = ["today", "last3days", "week", "month", "all"];
export const USER_ACTIVITY_RANGE_LABELS: Record<UserActivityRange, string> = {
    ...Object.fromEntries(Object.entries(TIME_RANGE_CONFIG).map(([key, config]) => [key, config.label])),
    all: "All",
} as Record<UserActivityRange, string>;

const DEFAULT_RANGE: UserActivityRange = "all";

// Caps how many quests we'll pull for a single window so the dashboard stays
// responsive; large engagements should narrow the time range instead.
const MAX_QUESTS = 1000;

export const useUserActivityChart = () => {
    const [range, setRange] = useState<UserActivityRange>(DEFAULT_RANGE);

    const selectedIndex = USER_ACTIVITY_RANGES.indexOf(range);

    const where = useMemo(() => {
        if (range === "all") return undefined;
        const { start, stop } = computeTimeWindow(TIME_RANGE_CONFIG[range]);
        return { createdAtGTE: start.toISOString(), createdAtLT: stop.toISOString() };
    }, [range]);

    const { data, loading, error } = useQuery<GetUserActivityChartResponse>(
        GET_USER_ACTIVITY_CHART,
        {
            variables: { where, first: MAX_QUESTS },
            fetchPolicy: "cache-and-network",
            pollInterval: 30000,
        }
    );

    const quests = useMemo((): UserActivityQuestNode[] => {
        const edges = data?.quests?.edges ?? [];
        const nodes = edges
            .map((edge) => edge?.node)
            .filter((node): node is UserActivityQuestNode => !!node);

        // The server already filters by window; this guards against stale
        // cached results leaking quests from outside the selected range.
        if (range === "all") return nodes;
        const { start, stop } = computeTimeWindow(TIME_RANGE_CONFIG[range]);
        return nodes.filter((node) => {
            const createdAt = moment(node.createdAt);
            return createdAt.isSameOrAfter(start) && createdAt.isBefore(stop);
        });
    }, [data, range]);

    const chartData = useMemo(() => buildUserActivityChart(quests), [quests]);

    const visibleBounds = useMemo(() => {
        const window = range === "all" ? undefined : computeTimeWindow(TIME_RANGE_CONFIG[range]);
        const fitted = computeVisibleBounds({
            window: window && { start: window.start.valueOf(), end: window.stop.valueOf() },
            minTimestamp: chartData.minTimestamp,
            maxTimestamp: chartData.maxTimestamp,
        });
        if (fitted) return fitted;

        // "All" with no data yet: fall back to the last 30 days.
        const fallback = computeTimeWindow(TIME_RANGE_CONFIG.month);
        return { start: fallback.start.valueOf(), end: fallback.stop.valueOf() };
    }, [range, chartData.minTimestamp, chartData.maxTimestamp]);

    const handleTabChange = (index: number) => {
        setRange(USER_ACTIVITY_RANGES[index]);
    };

    return {
        range,
        selectedIndex,
        chartData,
        visibleBounds,
        questCount: quests.length,
        userCount: chartData.rows.length,
        loading,
        error,
        handleTabChange,
    };
};
