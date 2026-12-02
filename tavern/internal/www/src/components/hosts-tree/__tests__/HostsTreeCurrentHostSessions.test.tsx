import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import HostsTreeDrawer from "../HostsTreeDrawer";
import { buildUnifiedGraphData } from "../../../pages/shell/utils/networkGraphUtils";

describe("HostsTreeDrawer focused host sessions", () => {
    it("displays all open shells (including offline beacons), PTYs, and outgoing SSH pivots on the currently focused host", () => {
        const now = Date.now();
        const futureIso = new Date(now + 120_000).toISOString();
        const staleIso = new Date(now - 600_000).toISOString();

        const knowledgeData = {
            currentHost: {
                id: "h-1",
                name: "web-01",
                primaryIP: "10.0.0.10",
                platform: "PLATFORM_LINUX",
                tags: { edges: [] },
                credentials: { edges: [] },
                files: { edges: [] },
                beacons: {
                    edges: [
                        {
                            node: {
                                id: "b-1",
                                name: "beacon-root",
                                principal: "root",
                                transport: "TRANSPORT_GRPC",
                                nextSeenAt: futureIso,
                                interval: 5,
                                shells: {
                                    edges: [
                                        {
                                            node: {
                                                id: "10",
                                                createdAt: "2026-01-01T12:00:00Z",
                                                closedAt: null,
                                                portals: [{ id: "1", closedAt: null }],
                                                pivots: {
                                                    edges: [
                                                        {
                                                            node: {
                                                                id: "piv-pty-10",
                                                                kind: "PTY",
                                                                destination: "pty",
                                                                closedAt: null,
                                                                data: "root@web-01:~#",
                                                            },
                                                        },
                                                        {
                                                            node: {
                                                                id: "piv-ssh-db",
                                                                kind: "SSH",
                                                                destination: "postgres@10.0.0.20:22",
                                                                closedAt: null,
                                                                data: "postgres@db-01:~$",
                                                            },
                                                        },
                                                    ],
                                                },
                                            },
                                        },
                                    ],
                                },
                            },
                        },
                        {
                            node: {
                                id: "b-2",
                                name: "beacon-offline-but-open-shell",
                                principal: "www-data",
                                transport: "TRANSPORT_HTTP1",
                                nextSeenAt: staleIso,
                                interval: 30,
                                shells: {
                                    edges: [
                                        {
                                            node: {
                                                id: "11",
                                                createdAt: "2026-01-01T12:01:00Z",
                                                closedAt: null,
                                                portals: [],
                                                pivots: {
                                                    edges: [
                                                        {
                                                            node: {
                                                                id: "piv-ssh-ext",
                                                                kind: "SSH",
                                                                destination: "ops@10.0.0.99:22",
                                                                closedAt: null,
                                                                data: "ops@jump:~$",
                                                            },
                                                        },
                                                    ],
                                                },
                                            },
                                        },
                                    ],
                                },
                            },
                        },
                    ],
                },
            },
            hosts: {
                edges: [
                    {
                        node: {
                            id: "h-2",
                            name: "db-01",
                            primaryIP: "10.0.0.20",
                            platform: "PLATFORM_LINUX",
                            beacons: { edges: [] },
                            credentials: { edges: [] },
                            files: { edges: [] },
                            tags: { edges: [] },
                        },
                    },
                ],
            },
            networkHosts: { edges: [] },
        };

        const graph = buildUnifiedGraphData({
            currentHostNode: knowledgeData.currentHost,
            hostId: "h-1",
            currentShellId: "10",
            currentHostTags: [],
            currentShellPivots: [],
            knowledgeData,
        });

        const onSelectShell = vi.fn();
        const onSelectPivot = vi.fn();

        render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={graph.networkHosts}
                shells={graph.hostShells}
                pivots={graph.nearbyPivots}
                currentHostBeacons={graph.currentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                onSelectShell={onSelectShell}
                onSelectPivot={onSelectPivot}
            />
        );

        const activeCard = screen.getByTestId("hosts-tree-host-curr-h-1");
        expect(activeCard).toHaveAttribute("data-current-host", "true");
        expect(activeCard).toHaveClass("border-l-2", "border-l-purple-400");
        expect(screen.queryByTestId("hosts-tree-current-indicator")).not.toBeInTheDocument();

        // Both open shells appear (even though b-2 missed its callback window)
        expect(within(activeCard).getByTestId("hosts-tree-shell-10")).toBeInTheDocument();
        expect(within(activeCard).getByTestId("hosts-tree-shell-11")).toBeInTheDocument();

        // PTY and both outgoing SSH pivots are displayed under the focused host card
        expect(within(activeCard).getByTestId("hosts-tree-pivot-piv-pty-10")).toBeInTheDocument();
        expect(within(activeCard).getByTestId("hosts-tree-pivot-piv-ssh-db")).toBeInTheDocument();
        expect(within(activeCard).getByTestId("hosts-tree-pivot-piv-ssh-ext")).toBeInTheDocument();

        // Clicking an outgoing SSH pivot passes the owning shellId
        fireEvent.click(within(activeCard).getByTestId("hosts-tree-pivot-piv-ssh-ext"));
        expect(onSelectPivot).toHaveBeenCalledWith(
            expect.objectContaining({ id: "piv-ssh-ext", shellId: "11" }),
            "11"
        );

        // New Host & New Credential actions live in Discovered Hosts header; footer copy is removed
        const networkSection = screen.getByTestId("hosts-tree-network-hosts-section");
        expect(within(networkSection).getByTestId("hosts-tree-add-button")).toBeInTheDocument();
        expect(
            within(networkSection).getByTestId("hosts-tree-add-credential-button")
        ).toBeInTheDocument();
        expect(screen.queryByText("Select a host, shell, pivot, or PTY")).not.toBeInTheDocument();
    });
});
