import { describe, it, expect } from "vitest";
import moment from "moment";
import { buildAdventureChains, buildUserActivityRows, formatPlatformTag } from "./transform";
import { UserActivityQuestNode } from "./types";

const user = (id: string, name: string) => ({ id, name, photoURL: "" });

const quest = (overrides: Partial<UserActivityQuestNode>): UserActivityQuestNode => ({
    id: "quest-1",
    name: "Quest",
    createdAt: "2026-01-01T06:00:00Z",
    tome: { tactic: "EXECUTION" },
    creator: user("u1", "Alex"),
    adventure: null,
    tasks: { edges: [] },
    ...overrides,
});

describe("formatPlatformTag", () => {
    it("strips the PLATFORM_ prefix and lowercases it", () => {
        expect(formatPlatformTag("PLATFORM_LINUX")).toBe("linux");
    });
});

describe("buildUserActivityRows", () => {
    it("places a standalone quest on its creator's row", () => {
        const rows = buildUserActivityRows([quest({})]);

        expect(rows).toHaveLength(1);
        expect(rows[0].userId).toBe("u1");
        expect(rows[0].points).toHaveLength(1);
        expect(rows[0].points[0].isOwnQuest).toBe(true);
        expect(rows[0].adventureGroups).toHaveLength(0);
    });

    it("converts createdAt into an epoch-millisecond timestamp", () => {
        const rows = buildUserActivityRows([quest({ createdAt: "2026-01-01T06:00:00Z" })]);
        expect(rows[0].points[0].timestamp).toBe(moment("2026-01-01T06:00:00Z").valueOf());
    });

    it("skips quests with no creator", () => {
        const rows = buildUserActivityRows([quest({ creator: null })]);
        expect(rows).toHaveLength(0);
    });

    it("shows every participant's row with the adventure group, greying out quests they didn't create", () => {
        const adventure = { id: "adv-1", name: "Chain A" };
        const quests = [
            quest({
                id: "q1",
                creator: user("u1", "Alex"),
                adventure,
                createdAt: "2026-01-01T02:00:00Z",
            }),
            quest({
                id: "q2",
                creator: user("u2", "Jordan"),
                adventure,
                createdAt: "2026-01-01T08:00:00Z",
            }),
        ];

        const rows = buildUserActivityRows(quests);
        const byId = Object.fromEntries(rows.map((row) => [row.userId, row]));

        // Both participants see the full two-quest chain in their own row.
        expect(byId.u1.points).toHaveLength(2);
        expect(byId.u2.points).toHaveLength(2);

        const alexOwn = byId.u1.points.find((p) => p.questId === "q1")!;
        const alexGhost = byId.u1.points.find((p) => p.questId === "q2")!;
        expect(alexOwn.isOwnQuest).toBe(true);
        expect(alexGhost.isOwnQuest).toBe(false);
        expect(alexGhost.creatorName).toBe("Jordan");

        // The grouping box spans both quests' timestamps, identically for both rows.
        expect(byId.u1.adventureGroups).toHaveLength(1);
        expect(byId.u1.adventureGroups[0].questIds.sort()).toEqual(["q1", "q2"]);
        expect(byId.u1.adventureGroups[0].startTime).toBe(moment("2026-01-01T02:00:00Z").valueOf());
        expect(byId.u1.adventureGroups[0].endTime).toBe(moment("2026-01-01T08:00:00Z").valueOf());
        expect(byId.u2.adventureGroups[0]).toEqual(byId.u1.adventureGroups[0]);
    });

    it("tallies the top platform/service/group tags from the user's own quest hosts", () => {
        const q = quest({
            tasks: {
                edges: [
                    {
                        node: {
                            beacon: {
                                host: {
                                    platform: "PLATFORM_LINUX",
                                    tags: {
                                        edges: [
                                            { node: { name: "service-3", kind: "service" } },
                                            { node: { name: "group-2", kind: "group" } },
                                        ],
                                    },
                                },
                            },
                        },
                    },
                ],
            },
        });

        const rows = buildUserActivityRows([q]);
        expect(rows[0].tags).toEqual({ platform: "linux", service: "service-3", group: "group-2" });
    });

    it("sorts rows by own quest count descending, then name", () => {
        const quests = [
            quest({ id: "q1", creator: user("u1", "Bo") }),
            quest({ id: "q2", creator: user("u2", "Avery") }),
            quest({ id: "q3", creator: user("u2", "Avery") }),
        ];
        const rows = buildUserActivityRows(quests);
        expect(rows.map((r) => r.userName)).toEqual(["Avery", "Bo"]);
    });
});

describe("buildAdventureChains", () => {
    it("builds one chronological chain per adventure, deduped across participant rows", () => {
        const adventure = { id: "adv-1", name: "Chain A" };
        const rows = buildUserActivityRows([
            quest({ id: "late", creator: user("u1", "Alex"), adventure, createdAt: "2026-01-01T08:00:00Z" }),
            quest({ id: "early", creator: user("u2", "Jordan"), adventure, createdAt: "2026-01-01T02:00:00Z" }),
            quest({ id: "solo", creator: user("u1", "Alex"), createdAt: "2026-01-01T04:00:00Z" }),
        ]);

        const chains = buildAdventureChains(rows);

        expect(chains.size).toBe(1);
        const chain = chains.get("adv-1")!;
        expect(chain.adventureName).toBe("Chain A");
        // Both rows list both quests, but each appears once, oldest first.
        expect(chain.steps.map((step) => step.questId)).toEqual(["early", "late"]);
        expect(chain.steps[0].creatorName).toBe("Jordan");
    });
});
