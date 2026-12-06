import { gql } from "@apollo/client";

// Fetches quests created within a time window, along with everything needed to
// place them on the per-user activity timeline: who created them, which
// adventure (if any) they belong to, their tactic (for marker color), and the
// hosts they touched (for the per-user platform/service/group tag summary).
export const GET_USER_ACTIVITY_CHART = gql`
    query GetUserActivityChart($where: QuestWhereInput, $first: Int) {
        quests(where: $where, first: $first, orderBy: [{ field: CREATED_AT, direction: DESC }]) {
            edges {
                node {
                    id
                    name
                    createdAt
                    tome {
                        tactic
                    }
                    creator {
                        id
                        name
                        photoURL
                    }
                    adventure {
                        id
                        name
                    }
                    tasks(first: 10) {
                        edges {
                            node {
                                beacon {
                                    host {
                                        platform
                                        tags(first: 20) {
                                            edges {
                                                node {
                                                    name
                                                    kind
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
`;
