// --- Raw GraphQL response shapes -------------------------------------------------

export interface UserActivityTagNode {
    name: string;
    kind: "group" | "service";
}

export interface UserActivityHostNode {
    platform: string;
    tags: { edges: Array<{ node: UserActivityTagNode } | null> };
}

export interface UserActivityTaskNode {
    beacon: {
        host: UserActivityHostNode;
    } | null;
}

export interface UserActivityCreatorNode {
    id: string;
    name: string;
    photoURL: string;
}

export interface UserActivityAdventureNode {
    id: string;
    name: string;
}

export interface UserActivityQuestNode {
    id: string;
    name: string;
    createdAt: string;
    tome: { tactic: string };
    creator: UserActivityCreatorNode | null;
    adventure: UserActivityAdventureNode | null;
    tasks: { edges: Array<{ node: UserActivityTaskNode } | null> };
}

export interface GetUserActivityChartResponse {
    quests: {
        edges: Array<{ node: UserActivityQuestNode } | null>;
    };
}

// --- Derived chart shapes ---------------------------------------------------------

// A single quest marker placed on a user's row.
export interface UserActivityPoint {
    questId: string;
    questName: string;
    tactic: string;
    createdAt: string;
    /** Epoch milliseconds, for placing the point on the timeline. */
    timestamp: number;
    /** False when this quest belongs to a shared adventure that someone else created. */
    isOwnQuest: boolean;
    adventureId?: string;
    adventureName?: string;
    creatorName?: string;
}

// A grouping box drawn around every quest in an adventure, within one user's row.
export interface UserActivityAdventureGroup {
    adventureId: string;
    adventureName: string;
    /** Epoch milliseconds spanning the adventure's earliest -> latest quest. */
    startTime: number;
    endTime: number;
    questIds: string[];
}

export interface UserActivityTagSummary {
    platform?: string;
    service?: string;
    group?: string;
}

export interface UserActivityRow {
    userId: string;
    userName: string;
    photoURL: string;
    tags: UserActivityTagSummary;
    points: UserActivityPoint[];
    adventureGroups: UserActivityAdventureGroup[];
    /** Count of quests this user actually created (excludes ghosted adventure quests). */
    ownQuestCount: number;
}

export interface UserActivityChartData {
    rows: UserActivityRow[];
    /** Earliest/latest timestamp across all rendered points, if any. */
    minTimestamp?: number;
    maxTimestamp?: number;
}

// One step in an adventure's chain of events, ordered by time.
export interface UserActivityChainStep {
    questId: string;
    questName: string;
    tactic: string;
    createdAt: string;
    timestamp: number;
    creatorName?: string;
}

export interface UserActivityAdventureChain {
    adventureId: string;
    adventureName: string;
    steps: UserActivityChainStep[];
}
