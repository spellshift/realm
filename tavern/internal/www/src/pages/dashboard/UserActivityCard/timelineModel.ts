import { UserActivityRow } from "./types";

// A quest shown directly on a user's row. Given a near-zero duration so it
// behaves like a point in react-calendar-timeline's time-range item model;
// ItemRenderer centers the diamond glyph on the item regardless of its
// (sub-pixel) computed width.
export interface QuestTimelineItem {
    id: string;
    group: string;
    start_time: number;
    end_time: number;
    kind: "quest";
    /** Vertical lane within the row (0 unless adventures overlap in time). */
    lane: number;
    laneCount: number;
    questId: string;
    questName: string;
    tactic: string;
    createdAt: string;
    isOwnQuest: boolean;
    adventureId?: string;
    adventureName?: string;
    creatorName?: string;
}

// The grouping pill drawn around every quest belonging to one adventure,
// within one participant's row.
export interface AdventureTimelineItem {
    id: string;
    group: string;
    start_time: number;
    end_time: number;
    kind: "adventure";
    lane: number;
    laneCount: number;
    adventureId: string;
    adventureName: string;
}

export type UserActivityTimelineItem = QuestTimelineItem | AdventureTimelineItem;

export interface UserActivityTimelineGroup {
    id: string;
    laneCount: number;
    userName: string;
    photoURL: string;
    tags: UserActivityRow["tags"];
}

export interface UserActivityTimelineModel {
    groups: UserActivityTimelineGroup[];
    items: UserActivityTimelineItem[];
}

// Keeps point items visually dimensionless (so they center on their exact
// timestamp) while still being a valid, orderable time range.
const POINT_DURATION_MS = 1;

interface LaneEntry {
    key: string;
    kind: "adventure" | "quest";
    start: number;
    end: number;
}

// Packs a row's adventures (and standalone quests) into the fewest vertical
// lanes such that nothing overlaps. An adventure needs `marginMs` of clear
// space around it (its pill is padded past its first/last quest); two plain
// quests only need to not coincide. When nothing overlaps, everything lands in
// lane 0, so rows without concurrent adventures look exactly as before.
const assignLanes = (entries: LaneEntry[], marginMs: number) => {
    const lanes: LaneEntry[][] = [];
    const laneOf = new Map<string, number>();

    const conflicts = (a: LaneEntry, b: LaneEntry) => {
        const margin = a.kind === "adventure" || b.kind === "adventure" ? marginMs : 0;
        return a.start - margin < b.end + margin && b.start - margin < a.end + margin;
    };

    [...entries]
        .sort((a, b) => a.start - b.start || a.end - b.end)
        .forEach((entry) => {
            let lane = lanes.findIndex((occupants) => !occupants.some((other) => conflicts(entry, other)));
            if (lane === -1) {
                lane = lanes.length;
                lanes.push([]);
            }
            lanes[lane].push(entry);
            laneOf.set(entry.key, lane);
        });

    return { laneOf, laneCount: Math.max(lanes.length, 1) };
};

interface BuildTimelineModelOptions {
    /** Clear space (ms) required around an adventure before another may share its lane. */
    laneMarginMs?: number;
}

export const buildTimelineModel = (
    rows: UserActivityRow[],
    { laneMarginMs = 0 }: BuildTimelineModelOptions = {}
): UserActivityTimelineModel => {
    const groups: UserActivityTimelineGroup[] = rows.map((row) => ({
        id: row.userId,
        userName: row.userName,
        photoURL: row.photoURL,
        tags: row.tags,
        laneCount: 1,
    }));

    const items: UserActivityTimelineItem[] = [];

    rows.forEach((row) => {
        const entries: LaneEntry[] = [
            ...row.adventureGroups.map((group) => ({
                key: `adventure:${group.adventureId}`,
                kind: "adventure" as const,
                start: group.startTime,
                end: group.endTime,
            })),
            ...row.points
                .filter((point) => !point.adventureId)
                .map((point) => ({
                    key: `quest:${point.questId}`,
                    kind: "quest" as const,
                    start: point.timestamp,
                    end: point.timestamp,
                })),
        ];
        const { laneOf, laneCount } = assignLanes(entries, laneMarginMs);
        const group = groups.find((candidate) => candidate.id === row.userId);
        if (group) group.laneCount = laneCount;

        // Adventure pills are pushed first so quest diamonds (pushed after,
        // for every row) render on top of them in the same row/lane.
        row.adventureGroups.forEach((group) => {
            items.push({
                id: `${row.userId}:adventure:${group.adventureId}`,
                group: row.userId,
                start_time: group.startTime,
                end_time: group.endTime,
                kind: "adventure",
                lane: laneOf.get(`adventure:${group.adventureId}`) ?? 0,
                laneCount,
                adventureId: group.adventureId,
                adventureName: group.adventureName,
            });
        });

        row.points.forEach((point) => {
            items.push({
                id: `${row.userId}:quest:${point.questId}`,
                group: row.userId,
                start_time: point.timestamp,
                end_time: point.timestamp + POINT_DURATION_MS,
                kind: "quest",
                // A quest in an adventure rides in its adventure's lane.
                lane: laneOf.get(point.adventureId ? `adventure:${point.adventureId}` : `quest:${point.questId}`) ?? 0,
                laneCount,
                questId: point.questId,
                questName: point.questName,
                tactic: point.tactic,
                createdAt: point.createdAt,
                isOwnQuest: point.isOwnQuest,
                adventureId: point.adventureId,
                adventureName: point.adventureName,
                creatorName: point.creatorName,
            });
        });
    });

    return { groups, items };
};
