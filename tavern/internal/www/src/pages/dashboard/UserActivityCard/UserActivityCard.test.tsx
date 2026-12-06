import { MockedProvider, MockedResponse } from "@apollo/client/testing";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, beforeEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { UserActivityCard } from ".";
import { GET_USER_ACTIVITY_CHART } from "./queries";

const host = (platform: string, tags: Array<{ name: string; kind: string }>) => ({
    platform,
    tags: { edges: tags.map((tag) => ({ node: tag })) },
});

const quest = (overrides: Record<string, unknown>) => ({
    id: "quest",
    name: "Quest",
    createdAt: "2026-12-01T12:00:00Z",
    tome: { tactic: "EXECUTION" },
    creator: { id: "u1", name: "Alex Morgan", photoURL: "" },
    adventure: null,
    tasks: { edges: [] },
    __typename: "Quest",
    ...overrides,
});

describe("UserActivityCard", () => {
    beforeEach(() => {
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        };
    });

    const buildMocks = (): MockedResponse[] => {
        return [
            {
                request: {
                    query: GET_USER_ACTIVITY_CHART,
                    variables: { where: undefined, first: 1000 },
                },
                result: {
                    data: {
                        quests: {
                            edges: [
                                {
                                    node: quest({
                                        id: "q1",
                                        name: "Recon sweep",
                                        creator: { id: "u1", name: "Alex Morgan", photoURL: "" },
                                        tasks: {
                                            edges: [
                                                {
                                                    node: {
                                                        beacon: {
                                                            host: host("PLATFORM_LINUX", [
                                                                { name: "service-3", kind: "service" },
                                                                { name: "group-2", kind: "group" },
                                                            ]),
                                                        },
                                                    },
                                                },
                                            ],
                                        },
                                    }),
                                },
                                {
                                    node: quest({
                                        id: "q2",
                                        name: "Chain step",
                                        tome: { tactic: "PERSISTENCE" },
                                        creator: { id: "u2", name: "Jordan Lee", photoURL: "" },
                                        adventure: { id: "adv-1", name: "Chain A" },
                                    }),
                                },
                                {
                                    node: quest({
                                        id: "q3",
                                        name: "Chain step 2",
                                        tome: { tactic: "EXFILTRATION" },
                                        creator: { id: "u1", name: "Alex Morgan", photoURL: "" },
                                        adventure: { id: "adv-1", name: "Chain A" },
                                    }),
                                },
                            ],
                        },
                    },
                },
            },
        ];
    };

    const renderCard = () =>
        render(
            <MockedProvider mocks={buildMocks()} addTypename={false}>
                <UserActivityCard />
            </MockedProvider>
        );

    it("renders a row per involved user with their quests and shared adventure", async () => {
        renderCard();

        expect(await screen.findByText("Alex Morgan")).toBeInTheDocument();
        expect(await screen.findByText("Jordan Lee")).toBeInTheDocument();

        // Alex's own-quest host tags surface in their row.
        expect(screen.getByText("linux")).toBeInTheDocument();
        expect(screen.getByText("service-3")).toBeInTheDocument();
        expect(screen.getByText("group-2")).toBeInTheDocument();

        // The shared adventure's name is shown as a grouping label — once per
        // participant row (Alex created q3, Jordan created q2).
        expect(screen.getAllByText("Chain A")).toHaveLength(2);

        // Markers for every quest rendered somewhere on the chart.
        expect(screen.getAllByRole("button", { name: /Quest/ }).length).toBeGreaterThanOrEqual(5);
    });

    it("shows the whole chain when hovering a quest that belongs to an adventure", async () => {
        renderCard();
        await screen.findByText("Alex Morgan");

        fireEvent.mouseEnter(screen.getAllByRole("button", { name: "Quest Chain step" })[0]);

        expect(screen.getByText("Adventure · 2 quests")).toBeInTheDocument();
        // Both steps of the chain are listed, not just the hovered quest.
        expect(screen.getByText("Chain step")).toBeInTheDocument();
        expect(screen.getByText("Chain step 2")).toBeInTheDocument();
    });

    it("shows only the quest when hovering a quest with no adventure", async () => {
        renderCard();
        await screen.findByText("Alex Morgan");

        fireEvent.mouseEnter(screen.getByRole("button", { name: "Quest Recon sweep" }));

        expect(screen.queryByText(/Adventure ·/)).not.toBeInTheDocument();
        expect(screen.getAllByText("Recon sweep").length).toBeGreaterThan(0);
    });

    it("snaps any horizontal scroll back so the grid and header can never drift apart", async () => {
        const { container } = renderCard();
        await screen.findByText("Alex Morgan");

        // Browsers can scroll even overflow-hidden containers (focus reveal,
        // selection drag, scrollIntoView); the chart must undo it.
        const grid = container.querySelector(".rct-scroll") as HTMLElement;
        grid.scrollLeft = 120;
        fireEvent.scroll(grid);

        expect(grid.scrollLeft).toBe(0);
    });
});
