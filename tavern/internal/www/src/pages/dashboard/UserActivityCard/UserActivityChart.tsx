import { FC, UIEvent, useMemo, useRef, useState } from "react";
import { ApolloError } from "@apollo/client";
import moment, { Moment } from "moment";
import Timeline, {
    DateHeader,
    ReactCalendarGroupRendererProps,
    ReactCalendarItemRendererProps,
    SidebarHeader,
    TimelineGroupBase,
    TimelineHeaders,
    Unit,
} from "react-calendar-timeline";
import "react-calendar-timeline/lib/Timeline.css";
import "./timeline-dark.css";
import { EmptyState, EmptyStateType } from "../../../components/tavern-base-ui/EmptyState";
import UserAvatar from "../../../components/page-wrapper/UserAvatar";
import { UserActivityChartData, UserActivityTagSummary } from "./types";
import { UserActivityTimelineItem, buildTimelineModel } from "./timelineModel";
import { UserActivityQuestMarker } from "./UserActivityQuestMarker";
import { UserActivityAdventureItem } from "./UserActivityAdventureItem";
import { UserActivityTooltip, UserActivityTooltipContent } from "./UserActivityTooltip";
import { buildAdventureChains } from "./transform";

interface UserActivityChartProps {
    loading: boolean;
    error: ApolloError | undefined;
    chartData: UserActivityChartData;
    range: string;
    visibleBounds: { start: number; end: number };
}

interface TimelineGroup extends TimelineGroupBase {
    userName: string;
    photoURL: string;
    tags: UserActivityTagSummary;
}

const PILL_HEIGHT = 40;
const QUEST_BOX = 24;
// Vertical pitch between lanes, leaving room for an adventure's label above its
// pill. A row with no concurrent adventures has one lane (a 104px row).
const LANE_PITCH = 68;
const ROW_PADDING = 36;
const ROW_HEIGHT = LANE_PITCH + ROW_PADDING;
const rowHeightFor = (laneCount: number) => laneCount * LANE_PITCH + ROW_PADDING;

// Adventures whose pills (including their fixed-pixel padding) would touch in
// time get separate lanes; this is that clearance as a share of the visible
// window (~40px on a typical chart width).
const LANE_MARGIN_RATIO = 0.04;
const SIDEBAR_WIDTH = 224;

// Compact header labels. The library's defaults are long ("Monday, November
// 30, 2026") and wrap inside narrow cells; hour cells show the date at
// midnight so a window that crosses days stays unambiguous.
const formatHeaderLabel = ([start]: [Moment, Moment], unit: Unit): string => {
    switch (unit) {
        case "year":
            return start.format("YYYY");
        case "month":
            return start.format("MMM YYYY");
        case "week":
        case "isoWeek":
            return start.format("MMM D");
        case "day":
            return start.format("ddd D");
        case "hour":
            return start.hour() === 0 ? start.format("ddd D") : start.format("h A");
        default:
            return start.format("h:mm A");
    }
};

// Safety net for browsers without `overflow: clip`: if anything inside the
// timeline gets scrolled, snap it back so the grid and header stay aligned.
const resetHorizontalScroll = (event: UIEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (target.scrollLeft !== 0) target.scrollLeft = 0;
};

// Intentionally a no-op: the visible window is fixed to the selected range.
const ignoreTimeChange = () => undefined;

const TagChip: FC<{ label: string }> = ({ label }) => (
    <span className="px-2 py-0.5 rounded-full bg-gray-700 text-gray-200 text-xs">{label}</span>
);

interface HoveredState {
    content: UserActivityTooltipContent;
    left: number;
    top: number;
}

export const UserActivityChart: FC<UserActivityChartProps> = ({ loading, error, chartData, range, visibleBounds }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const [hovered, setHovered] = useState<HoveredState | null>(null);

    const { groups, items } = useMemo(() => {
        const model = buildTimelineModel(chartData.rows, {
            laneMarginMs: (visibleBounds.end - visibleBounds.start) * LANE_MARGIN_RATIO,
        });
        const groups: TimelineGroup[] = model.groups.map((group) => ({
            id: group.id,
            title: group.userName,
            userName: group.userName,
            photoURL: group.photoURL,
            tags: group.tags,
            height: rowHeightFor(group.laneCount),
        }));
        return { groups, items: model.items };
    }, [chartData.rows, visibleBounds.start, visibleBounds.end]);

    const adventureChains = useMemo(() => buildAdventureChains(chartData.rows), [chartData.rows]);

    const handleHover = (anchor: HTMLElement | null, content: UserActivityTooltipContent | null) => {
        if (!content || !anchor || !containerRef.current) {
            setHovered(null);
            return;
        }
        const containerRect = containerRef.current.getBoundingClientRect();
        const anchorRect = anchor.getBoundingClientRect();
        setHovered({
            content,
            left: anchorRect.left - containerRect.left + anchorRect.width / 2,
            top: anchorRect.top - containerRect.top,
        });
    };

    const groupRenderer = ({ group }: ReactCalendarGroupRendererProps<TimelineGroup>) => (
        <div className="flex flex-col gap-1.5 min-w-0 py-2 px-3" style={{ lineHeight: "normal" }}>
            <div className="flex items-center gap-2">
                <UserAvatar name={group.userName} src={group.photoURL} />
                <span className="text-sm font-semibold text-gray-100 truncate">{group.userName}</span>
            </div>
            {(group.tags.platform || group.tags.service || group.tags.group) && (
                <div className="flex flex-col gap-1">
                    <span className="text-[11px] uppercase tracking-wide text-gray-400">Host tags</span>
                    <div className="flex flex-wrap gap-1">
                        {group.tags.platform && <TagChip label={group.tags.platform} />}
                        {group.tags.service && <TagChip label={group.tags.service} />}
                        {group.tags.group && <TagChip label={group.tags.group} />}
                    </div>
                </div>
            )}
        </div>
    );

    const showChain = (anchor: HTMLElement, adventureId: string) => {
        const chain = adventureChains.get(adventureId);
        if (chain) handleHover(anchor, { kind: "adventure", chain });
    };

    const itemRenderer = ({
        item,
        itemContext,
        getItemProps,
    }: ReactCalendarItemRendererProps<UserActivityTimelineItem>) => {
        // `getItemProps().style` has left/width locked to the item's real
        // (sub-pixel, for quests) geometry, so we read raw dimensions instead
        // and build our own style — this is also what lets the adventure
        // pill pad itself out in fixed pixels to fully encompass its quests,
        // regardless of zoom level.
        const { key, ref, onMouseDown, onMouseUp, onTouchStart, onTouchEnd, onDoubleClick, onContextMenu } =
            getItemProps({});
        const { left, width } = itemContext.dimensions;
        // With itemHeightRatio=1 the item's top is its row's top; lanes are
        // stacked symmetrically around the row's vertical center.
        const rowTop = itemContext.dimensions.top ?? 0;
        const centerY =
            rowTop + rowHeightFor(item.laneCount) / 2 + (item.lane - (item.laneCount - 1) / 2) * LANE_PITCH;

        if (item.kind === "adventure") {
            const PAD = 16;
            return (
                <div
                    key={key}
                    ref={ref}
                    onMouseDown={onMouseDown}
                    onMouseUp={onMouseUp}
                    onTouchStart={onTouchStart}
                    onTouchEnd={onTouchEnd}
                    onDoubleClick={onDoubleClick}
                    onContextMenu={onContextMenu}
                    className="absolute"
                    onMouseEnter={(e) => showChain(e.currentTarget, item.adventureId)}
                    onMouseLeave={() => handleHover(null, null)}
                    style={{ left: left - PAD, width: Math.max(width + PAD * 2, PAD * 2), top: centerY - PILL_HEIGHT / 2, height: PILL_HEIGHT, overflow: "visible" }}
                >
                    <UserActivityAdventureItem adventureName={item.adventureName} />
                </div>
            );
        }

        const questItem = item;
        const showQuest = (anchor: HTMLElement) => {
            const chain = questItem.adventureId ? adventureChains.get(questItem.adventureId) : undefined;
            handleHover(
                anchor,
                chain
                    ? { kind: "adventure", chain, activeQuestId: questItem.questId }
                    : { kind: "quest", quest: questItem }
            );
        };
        return (
            <div
                key={key}
                ref={ref}
                onMouseDown={onMouseDown}
                onMouseUp={onMouseUp}
                onTouchStart={onTouchStart}
                onTouchEnd={onTouchEnd}
                onDoubleClick={onDoubleClick}
                onContextMenu={onContextMenu}
                className="absolute"
                style={{ left, width, top: centerY - QUEST_BOX / 2, height: QUEST_BOX, overflow: "visible" }}
            >
                <UserActivityQuestMarker
                    questName={questItem.questName}
                    tactic={questItem.tactic}
                    isOwnQuest={questItem.isOwnQuest}
                    onMouseEnter={(e) => showQuest(e.currentTarget)}
                    onMouseLeave={() => handleHover(null, null)}
                    onFocus={(e) => showQuest(e.currentTarget)}
                    onBlur={() => handleHover(null, null)}
                />
            </div>
        );
    };

    if (loading && !chartData.rows.length) {
        return <EmptyState type={EmptyStateType.loading} label="Loading user activity..." />;
    }

    if (error) {
        return (
            <EmptyState
                type={EmptyStateType.error}
                label="Failed to load user activity"
                details={error.message}
            />
        );
    }

    if (chartData.rows.length === 0) {
        return (
            <EmptyState
                type={EmptyStateType.noData}
                label="No user activity available"
                details="Quests will appear here once users start running them"
            />
        );
    }

    return (
        <div ref={containerRef} className="relative w-full" onScrollCapture={resetHorizontalScroll}>
            <Timeline<UserActivityTimelineItem, TimelineGroup>
                key={`${range}:${visibleBounds.start}:${visibleBounds.end}`}
                groups={groups}
                items={items}
                defaultTimeStart={moment(visibleBounds.start)}
                defaultTimeEnd={moment(visibleBounds.end)}
                // The selected range is a fixed window (like Quest Timeline).
                // Drag, wheel and touch all funnel through onTimeChange, so
                // ignoring it (with no scroll slack from buffer=1) keeps the
                // header labels and events locked together.
                buffer={1}
                onTimeChange={ignoreTimeChange}
                sidebarWidth={SIDEBAR_WIDTH}
                lineHeight={ROW_HEIGHT}
                itemHeightRatio={1}
                stackItems={false}
                canMove={false}
                canResize={false}
                canChangeGroup={false}
                groupRenderer={groupRenderer}
                itemRenderer={itemRenderer}
                className="ua-timeline"
            >
                <TimelineHeaders>
                    <SidebarHeader>{({ getRootProps }) => <div {...getRootProps()} />}</SidebarHeader>
                    <DateHeader labelFormat={formatHeaderLabel} />
                </TimelineHeaders>
            </Timeline>
            {hovered && (
                <UserActivityTooltip content={hovered.content} left={hovered.left} top={hovered.top} />
            )}
        </div>
    );
};
