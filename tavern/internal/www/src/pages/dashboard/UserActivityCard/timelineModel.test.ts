import { describe, it, expect } from "vitest";
import { buildTimelineModel } from "./timelineModel";
import { UserActivityRow } from "./types";

const row = (overrides: Partial<UserActivityRow>): UserActivityRow => ({
    userId: "u1",
    userName: "Alex",
    photoURL: "",
    tags: {},
    points: [],
    adventureGroups: [],
    ownQuestCount: 0,
    ...overrides,
});

describe("buildTimelineModel", () => {
    it("produces one group per row and a unique item per quest", () => {
        const { groups, items } = buildTimelineModel([
            row({
                points: [
                    {
                        questId: "q1",
                        questName: "Recon",
                        tactic: "RECON",
                        createdAt: "2026-01-01T00:00:00Z",
                        timestamp: 1000,
                        isOwnQuest: true,
                    },
                ],
            }),
        ]);

        expect(groups).toEqual([{ id: "u1", userName: "Alex", photoURL: "", tags: {}, laneCount: 1 }]);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ id: "u1:quest:q1", group: "u1", kind: "quest", start_time: 1000 });
        expect(items[0].end_time).toBeGreaterThan(items[0].start_time);
    });

    it("orders an adventure's pill item before its quest items so quests render on top", () => {
        const { items } = buildTimelineModel([
            row({
                adventureGroups: [
                    { adventureId: "adv-1", adventureName: "Chain A", startTime: 1000, endTime: 2000, questIds: ["q1"] },
                ],
                points: [
                    {
                        questId: "q1",
                        questName: "Step",
                        tactic: "EXECUTION",
                        createdAt: "2026-01-01T00:00:00Z",
                        timestamp: 1000,
                        isOwnQuest: true,
                        adventureId: "adv-1",
                        adventureName: "Chain A",
                    },
                ],
            }),
        ]);

        expect(items.map((item) => item.kind)).toEqual(["adventure", "quest"]);
        expect(items[0].id).toBe("u1:adventure:adv-1");
        expect(items[1].id).toBe("u1:quest:q1");
    });

    it("gives the same quest a distinct item id per row it appears in (ghosted copies)", () => {
        const { items } = buildTimelineModel([
            row({
                userId: "u1",
                points: [
                    {
                        questId: "q2",
                        questName: "Shared",
                        tactic: "PERSISTENCE",
                        createdAt: "2026-01-01T00:00:00Z",
                        timestamp: 5000,
                        isOwnQuest: true,
                    },
                ],
            }),
            row({
                userId: "u2",
                userName: "Jordan",
                points: [
                    {
                        questId: "q2",
                        questName: "Shared",
                        tactic: "PERSISTENCE",
                        createdAt: "2026-01-01T00:00:00Z",
                        timestamp: 5000,
                        isOwnQuest: false,
                        creatorName: "Alex",
                    },
                ],
            }),
        ]);

        expect(items.map((item) => item.id)).toEqual(["u1:quest:q2", "u2:quest:q2"]);
    });
});

describe("buildTimelineModel lanes", () => {
    const point = (questId: string, timestamp: number, adventureId?: string) => ({
        questId,
        questName: questId,
        tactic: "EXECUTION",
        createdAt: "2026-01-01T00:00:00Z",
        timestamp,
        isOwnQuest: true,
        adventureId,
        adventureName: adventureId,
    });
    const group = (adventureId: string, startTime: number, endTime: number, questIds: string[]) => ({
        adventureId,
        adventureName: adventureId,
        startTime,
        endTime,
        questIds,
    });
    const lanesOf = (items: ReturnType<typeof buildTimelineModel>["items"]) =>
        Object.fromEntries(items.map((item) => [item.id.split(":").slice(1).join(":"), item.lane]));

    it("keeps everything in one lane when no adventures overlap", () => {
        const { items, groups } = buildTimelineModel([
            row({
                adventureGroups: [group("a", 0, 100, ["q1"]), group("b", 1000, 1100, ["q2"])],
                points: [point("q1", 0, "a"), point("q2", 1000, "b"), point("solo", 5000)],
            }),
        ]);

        expect(new Set(items.map((item) => item.lane))).toEqual(new Set([0]));
        expect(groups[0].laneCount).toBe(1);
    });

    it("puts adventures that run at the same time in different lanes, with their quests following", () => {
        const { items, groups } = buildTimelineModel([
            row({
                adventureGroups: [group("a", 0, 1000, ["q1", "q2"]), group("b", 500, 1500, ["q3", "q4"])],
                points: [point("q1", 0, "a"), point("q2", 1000, "a"), point("q3", 500, "b"), point("q4", 1500, "b")],
            }),
        ]);
        const lanes = lanesOf(items);

        expect(lanes["adventure:a"]).toBe(0);
        expect(lanes["adventure:b"]).toBe(1);
        expect([lanes["quest:q1"], lanes["quest:q2"]]).toEqual([0, 0]);
        expect([lanes["quest:q3"], lanes["quest:q4"]]).toEqual([1, 1]);
        expect(groups[0].laneCount).toBe(2);
        expect(items.every((item) => item.laneCount === 2)).toBe(true);
    });

    it("reuses a lane once an earlier adventure is clear of the next one by the margin", () => {
        const { items } = buildTimelineModel(
            [row({ adventureGroups: [group("a", 0, 100, ["q1"]), group("b", 150, 300, ["q2"])], points: [point("q1", 0, "a"), point("q2", 150, "b")] })],
            { laneMarginMs: 100 }
        );
        // 50ms apart is inside the 100ms margin, so b can't share a's lane.
        expect(lanesOf(items)["adventure:b"]).toBe(1);

        const spaced = buildTimelineModel(
            [row({ adventureGroups: [group("a", 0, 100, ["q1"]), group("b", 400, 500, ["q2"])], points: [point("q1", 0, "a"), point("q2", 400, "b")] })],
            { laneMarginMs: 100 }
        );
        expect(lanesOf(spaced.items)["adventure:b"]).toBe(0);
    });

    it("moves a standalone quest out of the way of an adventure it falls inside, but not off other quests", () => {
        const { items } = buildTimelineModel([
            row({
                adventureGroups: [group("a", 0, 1000, ["q1", "q2"])],
                points: [point("q1", 0, "a"), point("q2", 1000, "a"), point("inside", 500), point("near1", 5000), point("near2", 5001)],
            }),
        ]);
        const lanes = lanesOf(items);

        expect(lanes["quest:inside"]).toBe(1);
        // Plain quests only need to not coincide, so close neighbours stay together.
        expect([lanes["quest:near1"], lanes["quest:near2"]]).toEqual([0, 0]);
    });
});
