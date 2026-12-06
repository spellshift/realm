import moment from "moment";
import {
    UserActivityAdventureChain,
    UserActivityAdventureGroup,
    UserActivityChartData,
    UserActivityPoint,
    UserActivityQuestNode,
    UserActivityRow,
    UserActivityTagSummary,
} from "./types";

// Converts a HostPlatform enum value (e.g. "PLATFORM_LINUX") into the short,
// lowercase tag used elsewhere in the UI (e.g. "linux").
export const formatPlatformTag = (platform: string): string =>
    platform.replace(/^PLATFORM_/, "").toLowerCase();

// Picks the most frequently occurring key in a tally, if any.
const topKey = (tally: Record<string, number>): string | undefined => {
    let best: string | undefined;
    let bestCount = 0;
    Object.entries(tally).forEach(([key, count]) => {
        if (count > bestCount) {
            best = key;
            bestCount = count;
        }
    });
    return best;
};

const tallyTagsForQuest = (
    quest: UserActivityQuestNode,
    platformTally: Record<string, number>,
    serviceTally: Record<string, number>,
    groupTally: Record<string, number>
) => {
    quest.tasks.edges.forEach((taskEdge) => {
        const host = taskEdge?.node.beacon?.host;
        if (!host) return;

        if (host.platform && host.platform !== "PLATFORM_UNSPECIFIED") {
            const platformTag = formatPlatformTag(host.platform);
            platformTally[platformTag] = (platformTally[platformTag] || 0) + 1;
        }

        host.tags.edges.forEach((tagEdge) => {
            const tag = tagEdge?.node;
            if (!tag) return;
            const tally = tag.kind === "service" ? serviceTally : groupTally;
            tally[tag.name] = (tally[tag.name] || 0) + 1;
        });
    });
};

export const buildUserActivityRows = (quests: UserActivityQuestNode[]): UserActivityRow[] => {
    // Only quests with a known creator can be placed on a user's row.
    const attributedQuests = quests.filter((quest) => quest.creator);

    // Group quests by adventure so we can compute each adventure's span and
    // participant list (every distinct creator across its quests) up front.
    const adventureQuests = new Map<string, UserActivityQuestNode[]>();
    attributedQuests.forEach((quest) => {
        if (!quest.adventure) return;
        const list = adventureQuests.get(quest.adventure.id) ?? [];
        list.push(quest);
        adventureQuests.set(quest.adventure.id, list);
    });

    interface UserAccumulator {
        userId: string;
        userName: string;
        photoURL: string;
        ownQuests: UserActivityQuestNode[];
        involvedAdventureIds: Set<string>;
        platformTally: Record<string, number>;
        serviceTally: Record<string, number>;
        groupTally: Record<string, number>;
    }

    const users = new Map<string, UserAccumulator>();
    const getUser = (quest: UserActivityQuestNode): UserAccumulator => {
        const creator = quest.creator!;
        let user = users.get(creator.id);
        if (!user) {
            user = {
                userId: creator.id,
                userName: creator.name,
                photoURL: creator.photoURL,
                ownQuests: [],
                involvedAdventureIds: new Set(),
                platformTally: {},
                serviceTally: {},
                groupTally: {},
            };
            users.set(creator.id, user);
        }
        return user;
    };

    attributedQuests.forEach((quest) => {
        const user = getUser(quest);
        user.ownQuests.push(quest);
        if (quest.adventure) user.involvedAdventureIds.add(quest.adventure.id);
        tallyTagsForQuest(quest, user.platformTally, user.serviceTally, user.groupTally);
    });

    const rows: UserActivityRow[] = Array.from(users.values()).map((user) => {
        const ownQuestIds = new Set(user.ownQuests.map((quest) => quest.id));

        const points: UserActivityPoint[] = [];
        const adventureGroups: UserActivityAdventureGroup[] = [];

        // Standalone quests: created by this user and not part of any adventure.
        user.ownQuests
            .filter((quest) => !quest.adventure)
            .forEach((quest) => {
                points.push({
                    questId: quest.id,
                    questName: quest.name,
                    tactic: quest.tome.tactic,
                    createdAt: quest.createdAt,
                    timestamp: moment(quest.createdAt).valueOf(),
                    isOwnQuest: true,
                });
            });

        // Every adventure this user participated in: show the full chain in
        // their row (their own quests in color, everyone else's greyed out),
        // wrapped in one grouping box spanning the adventure's quests.
        user.involvedAdventureIds.forEach((adventureId) => {
            const adventureParticipants = adventureQuests.get(adventureId) ?? [];
            if (adventureParticipants.length === 0) return;

            const adventureName = adventureParticipants[0].adventure!.name;
            let startTime = Infinity;
            let endTime = -Infinity;
            const questIds: string[] = [];

            adventureParticipants.forEach((quest) => {
                const timestamp = moment(quest.createdAt).valueOf();
                startTime = Math.min(startTime, timestamp);
                endTime = Math.max(endTime, timestamp);
                questIds.push(quest.id);

                points.push({
                    questId: quest.id,
                    questName: quest.name,
                    tactic: quest.tome.tactic,
                    createdAt: quest.createdAt,
                    timestamp,
                    isOwnQuest: ownQuestIds.has(quest.id),
                    adventureId,
                    adventureName,
                    creatorName: quest.creator?.name,
                });
            });

            adventureGroups.push({ adventureId, adventureName, startTime, endTime, questIds });
        });

        points.sort((a, b) => a.timestamp - b.timestamp);

        const tags: UserActivityTagSummary = {
            platform: topKey(user.platformTally),
            service: topKey(user.serviceTally),
            group: topKey(user.groupTally),
        };

        return {
            userId: user.userId,
            userName: user.userName,
            photoURL: user.photoURL,
            tags,
            points,
            adventureGroups,
            ownQuestCount: user.ownQuests.length,
        };
    });

    rows.sort((a, b) => b.ownQuestCount - a.ownQuestCount || a.userName.localeCompare(b.userName));

    return rows;
};

export const buildUserActivityChart = (quests: UserActivityQuestNode[]): UserActivityChartData => {
    const rows = buildUserActivityRows(quests);

    let minTimestamp: number | undefined;
    let maxTimestamp: number | undefined;
    rows.forEach((row) => {
        row.points.forEach((point) => {
            minTimestamp = minTimestamp === undefined ? point.timestamp : Math.min(minTimestamp, point.timestamp);
            maxTimestamp = maxTimestamp === undefined ? point.timestamp : Math.max(maxTimestamp, point.timestamp);
        });
    });

    return { rows, minTimestamp, maxTimestamp };
};

// Collapses the per-row adventure points into one chronological chain per
// adventure (every row repeats the full chain, so dedupe by quest id).
export const buildAdventureChains = (rows: UserActivityRow[]): Map<string, UserActivityAdventureChain> => {
    const chains = new Map<string, UserActivityAdventureChain>();
    rows.forEach((row) => {
        row.points.forEach((point) => {
            if (!point.adventureId) return;
            let chain = chains.get(point.adventureId);
            if (!chain) {
                chain = {
                    adventureId: point.adventureId,
                    adventureName: point.adventureName ?? "Adventure",
                    steps: [],
                };
                chains.set(point.adventureId, chain);
            }
            if (chain.steps.some((step) => step.questId === point.questId)) return;
            chain.steps.push({
                questId: point.questId,
                questName: point.questName,
                tactic: point.tactic,
                createdAt: point.createdAt,
                timestamp: point.timestamp,
                creatorName: point.creatorName,
            });
        });
    });
    chains.forEach((chain) => chain.steps.sort((a, b) => a.timestamp - b.timestamp));
    return chains;
};
