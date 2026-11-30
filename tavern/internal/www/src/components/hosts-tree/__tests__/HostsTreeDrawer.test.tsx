import React from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom";
import HostsTreeDrawer, {
    HostsTreeView,
    buildHostsTreeSections,
    filterHostsTreeSections,
} from "../HostsTreeDrawer";
import {
    KnowledgeBeaconItem,
    KnowledgeHostItem,
    KnowledgeShellItem,
    ShellPivotItem,
    ShellTaskItem,
} from "../../../pages/shell/hooks/useShellData";
import { buildUnifiedGraphData } from "../../../pages/shell/utils/networkGraphUtils";
import { SupportedTransports } from "../../../utils/enums";

vi.mock("@chakra-ui/react", async () => {
    const actual = await vi.importActual("@chakra-ui/react");
    return {
        ...actual,
        Tooltip: ({ children, label }: any) => (
            <div title={typeof label === "string" ? label : "tooltip"}>{children}</div>
        ),
    };
});

describe("HostsTreeDrawer & HostsTreeView", () => {
    const sampleCurrentHostBeacons: KnowledgeBeaconItem[] = [
        {
            id: "b-1",
            name: "beacon-web",
            principal: "root",
            transport: SupportedTransports.GRPC,
            interval: 5,
            isOnline: true,
            hostId: "h-1",
            hostName: "web-01",
        },
    ];

    const sampleHosts: KnowledgeHostItem[] = [
        {
            id: "h-1",
            hostId: "h-1",
            name: "web-01",
            hostname: "web-01.corp",
            primaryIP: "10.0.0.10",
            ipAddress: "10.0.0.10",
            subnet: "10.0.0.0/24",
            openPorts: [22, 80],
            tags: [],
            beaconCount: 1,
            beacons: sampleCurrentHostBeacons,
            primaryBeaconId: "b-1",
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: true,
            sharedTags: [],
            sameSubnet: true,
        },
        {
            id: "h-2",
            hostId: "h-2",
            name: "db-01",
            hostname: "db-01.corp",
            primaryIP: "10.0.0.20",
            ipAddress: "10.0.0.20",
            subnet: "10.0.0.0/24",
            openPorts: [22, 5432],
            tags: [],
            beaconCount: 2,
            beacons: [
                {
                    id: "b-2",
                    name: "beacon-db",
                    principal: "postgres",
                    transport: SupportedTransports.GRPC,
                    interval: 10,
                    isOnline: true,
                    hostId: "h-2",
                    hostName: "db-01",
                },
                {
                    id: "b-3",
                    name: "beacon-dead",
                    principal: "root",
                    transport: SupportedTransports.HTTP1,
                    interval: 60,
                    isOnline: false,
                    hostId: "h-2",
                    hostName: "db-01",
                },
            ],
            primaryBeaconId: "b-2",
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
        },
        {
            id: "nh-3",
            networkHostId: "nh-3",
            name: "fileserver",
            hostname: "fileserver.corp",
            primaryIP: "10.0.0.30",
            ipAddress: "10.0.0.30",
            subnet: "10.0.0.0/24",
            openPorts: [22, 445],
            tags: [],
            beaconCount: 0,
            beacons: [],
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
            isReachable: true,
        },
        {
            id: "nh-4",
            networkHostId: "nh-4",
            name: "unreachable-ext",
            hostname: "unreachable-ext.remote",
            primaryIP: "192.168.50.9",
            ipAddress: "192.168.50.9",
            subnet: "192.168.50.0/24",
            openPorts: [22],
            tags: [],
            beaconCount: 0,
            beacons: [],
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: false,
            isReachable: false,
        },
        {
            id: "h-5",
            hostId: "h-5",
            name: "app-01",
            hostname: "app-01.corp",
            primaryIP: "10.0.0.50",
            ipAddress: "10.0.0.50",
            subnet: "10.0.0.0/24",
            openPorts: [22, 8080],
            tags: [],
            beaconCount: 1,
            beacons: [
                {
                    id: "b-5",
                    name: "beacon-app",
                    principal: "root",
                    transport: SupportedTransports.GRPC,
                    interval: 5,
                    isOnline: true,
                    hostId: "h-5",
                    hostName: "app-01",
                },
            ],
            primaryBeaconId: "b-5",
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
            isReachable: true,
        },
    ];

    const sampleShells: KnowledgeShellItem[] = [
        {
            id: "10",
            createdAt: "2026-01-01T12:00:00Z",
            beaconId: "b-1",
            beaconName: "beacon-web",
            beaconPrincipal: "root",
            beaconOnline: true,
            isLive: true,
            ownerId: "u-me",
            ownerName: "kcarretto",
            hostId: "h-1",
            hostName: "web-01",
            isCurrentHost: true,
            activeUsers: [
                { id: "u1", name: "alice" },
                { id: "u2", name: "bob" },
            ],
            tasks: [
                {
                    id: "t-10",
                    input: "file.list('/var/www/html')",
                    output: "index.php wp-config.php",
                },
            ],
        },
        {
            id: "20",
            createdAt: "2026-01-01T12:02:00Z",
            beaconId: "b-2",
            beaconName: "beacon-db",
            beaconPrincipal: "postgres",
            beaconOnline: true,
            isLive: true,
            ownerId: "u-3",
            ownerName: "carol",
            hostId: "h-2",
            hostName: "db-01",
            isCurrentHost: false,
            activeUsers: [{ id: "u3", name: "carol" }],
            tasks: [
                {
                    id: "t-20",
                    input: "process.list()",
                    output: "postgres-worker-15",
                },
            ],
        },
        {
            id: "21",
            createdAt: "2026-01-01T11:00:00Z",
            beaconId: "b-3",
            beaconName: "beacon-dead",
            beaconPrincipal: "root",
            beaconOnline: false,
            isLive: false,
            ownerId: "u-me",
            ownerName: "kcarretto",
            hostId: "h-2",
            hostName: "db-01",
            isCurrentHost: false,
            tasks: [
                {
                    id: "t-21",
                    input: "sys.shell('pg_dumpall')",
                    output: "CREATE ROLE audit_admin",
                },
            ],
        },
        {
            id: "50",
            createdAt: "2026-01-01T12:05:00Z",
            beaconId: "b-5",
            beaconName: "beacon-app",
            beaconPrincipal: "root",
            beaconOnline: true,
            isLive: true,
            ownerId: "u-me",
            ownerName: "kcarretto",
            hostId: "h-5",
            hostName: "app-01",
            isCurrentHost: false,
            activeUsers: [{ id: "u-me", name: "kcarretto" }],
        },
    ];

    const samplePivots: ShellPivotItem[] = [
        {
            id: "piv-pty-1",
            kind: "PTY",
            destination: "pty",
            closedAt: null,
            data: "root@web-01:~# systemctl status nginx\r\n",
            shellId: "10",
            hostId: "h-1",
        },
        {
            id: "piv-closed-pty",
            kind: "PTY",
            destination: "pty",
            closedAt: "2026-01-01T11:30:00Z",
            data: "\x1b[32muid=0(root)\x1b[0m gid=0(root)\r\n",
            shellId: "10",
            hostId: "h-1",
        },
        {
            id: "piv-ssh-2",
            kind: "SSH",
            destination: "postgres@10.0.0.20:22",
            closedAt: null,
            data: "postgres@db-01:~$ psql -l\r\n",
            shellId: "20",
            hostId: "h-2",
        },
        {
            id: "piv-closed-ssh",
            kind: "SSH",
            destination: "postgres@10.0.0.20:22",
            closedAt: "2026-01-01T11:45:00Z",
            data: "Linux db-01 6.1.0-amd64\r\n",
            shellId: "20",
            hostId: "h-2",
        },
        {
            id: "piv-closed-failed",
            kind: "SSH",
            destination: "root@10.0.0.99:22",
            closedAt: "2026-01-01T12:01:00Z",
            data: "[-] connection refused",
            shellId: "10",
        },
    ];

    it("renders overarching Hosts and Discovered Hosts sections with left-border active indicator, outgoing pivots, inline actions, and X close controls", () => {
        const onSelectPivot = vi.fn();
        const onClosePivot = vi.fn();
        const onOpenSshWithTarget = vi.fn();

        const outgoingSshPivot: ShellPivotItem = {
            id: "piv-out-ssh",
            kind: "SSH",
            destination: "deploy@10.0.0.40:22",
            closedAt: null,
            data: "deploy@jump:~$ id\r\n",
            shellId: "10",
            hostId: "h-1",
        };
        const pivotsWithOutgoing = [...samplePivots, outgoingSshPivot];

        const sections = buildHostsTreeSections({
            hosts: sampleHosts,
            shells: sampleShells,
            pivots: pivotsWithOutgoing,
            currentHostBeacons: sampleCurrentHostBeacons,
            currentHostId: "h-1",
            currentHostName: "web-01",
            currentHostIp: "10.0.0.10",
            currentShellId: "10",
        });

        expect(sections.currentHostNode?.name).toBe("web-01");
        expect(sections.currentHostNode?.beacons.map((b) => b.id)).toEqual(["b-1"]);
        expect(sections.currentHostNode?.closedPivots.map((p) => p.id)).toEqual(["piv-closed-pty"]);
        expect(sections.activePivotHosts.map((n) => n.name)).toEqual(["10.0.0.40", "db-01"]);
        expect(sections.hiddenOtherHosts.map((n) => n.name)).toEqual(["app-01"]);
        expect(sections.availablePivotHosts.map((n) => n.name)).toEqual([
            "fileserver",
            "unreachable-ext",
        ]);
        expect(sections.visibleHostCount).toBe(5);
        expect(sections.activePivotCount).toBe(3);

        const { rerender } = render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={sampleHosts}
                shells={sampleShells}
                pivots={pivotsWithOutgoing}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                currentUserId="u-me"
                currentUserName="kcarretto"
                onSelectPivot={onSelectPivot}
                onClosePivot={onClosePivot}
                onOpenSshWithTarget={onOpenSshWithTarget}
            />
        );

        expect(screen.getByTestId("shell-hosts-drawer")).toBeInTheDocument();

        // Header shows Access title (no legacy breadcrumb) and Close button; footer prompt removed
        expect(screen.getByTestId("hosts-tree-header-title")).toHaveTextContent("Access");
        expect(screen.queryByTestId("hosts-tree-breadcrumb-hosts")).not.toBeInTheDocument();
        expect(screen.getByLabelText("Close access drawer")).toBeInTheDocument();
        expect(screen.queryByText("Select a host, shell, pivot, or PTY")).not.toBeInTheDocument();

        // Quick search bar sits inline with Filters (0) button
        expect(screen.getByTestId("hosts-tree-quick-search")).toHaveAttribute(
            "placeholder",
            "Search by hostname or ip"
        );
        expect(screen.getByTestId("hosts-tree-filters-button")).toHaveTextContent("Filters (0)");

        // No green status labels or dots
        expect(screen.queryByText("Online")).not.toBeInTheDocument();
        expect(screen.queryByText("Connected")).not.toBeInTheDocument();

        // Overarching Hosts & Discovered Hosts card sections replace Specific Host View
        const hostsSection = screen.getByTestId("hosts-tree-beacon-hosts-section");
        const discoveredSection = screen.getByTestId("hosts-tree-network-hosts-section");
        expect(hostsSection).toBeInTheDocument();
        expect(discoveredSection).toBeInTheDocument();

        // New Host -> New Credential buttons live inline in Discovered Hosts header
        const addButton = within(discoveredSection).getByTestId("hosts-tree-add-button");
        const addCredentialButton = within(discoveredSection).getByTestId(
            "hosts-tree-add-credential-button"
        );
        expect(
            addButton.compareDocumentPosition(addCredentialButton) & Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy();
        expect(screen.getByTestId("hosts-tree-add-plus-icon")).toBeInTheDocument();
        expect(screen.getByTestId("hosts-tree-add-credential-plus-icon")).toBeInTheDocument();

        // Active host card uses left purple outline border (no inner vertical bar icon) and shows shells, PTY, and outgoing SSH pivot
        const currentCard = screen.getByTestId("hosts-tree-host-curr-h-1");
        expect(hostsSection).toContainElement(currentCard);
        expect(currentCard).toHaveAttribute("data-current-host", "true");
        expect(currentCard).toHaveClass("border-l-2", "border-l-purple-400");
        expect(screen.queryByTestId("hosts-tree-current-indicator")).not.toBeInTheDocument();
        expect(within(currentCard).getByTestId("hosts-tree-shell-10")).toBeInTheDocument();
        expect(hostsSection).toContainElement(screen.getByTestId("hosts-tree-host-host-h-2"));
        expect(hostsSection).toContainElement(screen.getByTestId("hosts-tree-host-host-h-5"));
        expect(discoveredSection).toContainElement(
            screen.getByTestId("hosts-tree-host-host-nh-4")
        );
        expect(discoveredSection).toHaveTextContent("unreachable-ext");

        // Both active PTY and outgoing SSH pivot show on the current host card with right-aligned X close buttons; clicking X closes without selecting
        const ptyRow = within(currentCard).getByTestId("hosts-tree-pivot-piv-pty-1");
        const outgoingRow = within(currentCard).getByTestId("hosts-tree-pivot-piv-out-ssh");
        expect(ptyRow).toHaveTextContent("PTY");
        expect(ptyRow).not.toHaveTextContent(/PTY\s*PTY/);
        expect(ptyRow).not.toHaveTextContent("#piv-pty-1");
        expect(outgoingRow).toHaveTextContent("deploy@10.0.0.40:22");

        const closePtyBtn = within(currentCard).getByTestId("hosts-tree-close-pivot-piv-pty-1");
        const closeSshBtn = within(currentCard).getByTestId("hosts-tree-close-pivot-piv-out-ssh");
        expect(closePtyBtn).toBeEnabled();
        expect(closeSshBtn).toBeEnabled();
        fireEvent.click(closePtyBtn);
        expect(onClosePivot).toHaveBeenCalledWith(expect.objectContaining({ id: "piv-pty-1" }));
        fireEvent.click(closeSshBtn);
        expect(onClosePivot).toHaveBeenCalledWith(expect.objectContaining({ id: "piv-out-ssh" }));
        expect(onSelectPivot).not.toHaveBeenCalled();

        // Disabled state while closing
        rerender(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={sampleHosts}
                shells={sampleShells}
                pivots={pivotsWithOutgoing}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                currentUserId="u-me"
                currentUserName="kcarretto"
                onSelectPivot={onSelectPivot}
                onClosePivot={onClosePivot}
                closingPivotIds={["piv-out-ssh"]}
                onOpenSshWithTarget={onOpenSshWithTarget}
            />
        );
        expect(
            within(screen.getByTestId("hosts-tree-host-curr-h-1")).getByTestId(
                "hosts-tree-close-pivot-piv-out-ssh"
            )
        ).toBeDisabled();

        // Discovered Host card shows fileserver without Beacon Host badge and triggers SSH target on click
        const discoveredCard = screen.getByTestId("hosts-tree-host-host-nh-3");
        expect(discoveredSection).toContainElement(discoveredCard);
        expect(discoveredCard).toHaveTextContent("fileserver");
        fireEvent.click(within(discoveredCard).getByRole("button"));
        expect(onOpenSshWithTarget).toHaveBeenCalledWith("10.0.0.30:22");

        // Closed toggle on current host works for transcripts and does NOT render X close button
        const currentToggle = screen.getByTestId("hosts-tree-toggle-closed-curr-h-1");
        fireEvent.click(currentToggle);
        const closedPtyRow = screen.getByTestId("hosts-tree-closed-pivot-piv-closed-pty");
        expect(closedPtyRow).toHaveTextContent("Transcript");
        expect(
            screen.queryByTestId("hosts-tree-close-pivot-piv-closed-pty")
        ).not.toBeInTheDocument();
        fireEvent.click(closedPtyRow);
        expect(onSelectPivot).toHaveBeenCalledWith(
            expect.objectContaining({ id: "piv-closed-pty" }),
            "10"
        );
        fireEvent.click(currentToggle);
        expect(screen.queryByTestId("hosts-tree-closed-pivot-piv-closed-pty")).not.toBeInTheDocument();
    });

    it("supports overarching Hosts & Discovered Hosts cards with Host -> Shell -> Pivot/PTY hierarchy, Zap badges, and priority navigation", () => {
        const onSelectShell = vi.fn();
        const onCreateShellForHost = vi.fn();
        const onSelectPivot = vi.fn();
        const onOpenSshWithTarget = vi.fn();

        const multiBeaconHost: KnowledgeHostItem = {
            id: "h-multi",
            hostId: "h-multi",
            name: "bastion-01",
            hostname: "bastion-01.corp",
            primaryIP: "10.0.0.60",
            ipAddress: "10.0.0.60",
            subnet: "10.0.0.0/24",
            openPorts: [22],
            tags: [],
            beaconCount: 3,
            beacons: [
                {
                    id: "b-low",
                    name: "beacon-www",
                    principal: "www-data",
                    transport: SupportedTransports.HTTP1,
                    interval: 1,
                    isOnline: true,
                    hostId: "h-multi",
                    hostName: "bastion-01",
                },
                {
                    id: "b-root-http",
                    name: "beacon-root-http",
                    principal: "root",
                    transport: SupportedTransports.HTTP1,
                    interval: 5,
                    isOnline: true,
                    hostId: "h-multi",
                    hostName: "bastion-01",
                },
                {
                    id: "b-root-grpc",
                    name: "beacon-root-grpc",
                    principal: "root",
                    transport: SupportedTransports.GRPC,
                    interval: 10,
                    isOnline: true,
                    hostId: "h-multi",
                    hostName: "bastion-01",
                },
            ],
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
            isReachable: true,
        };

        const collabHost: KnowledgeHostItem = {
            id: "h-collab",
            hostId: "h-collab",
            name: "collab-01",
            hostname: "collab-01.corp",
            primaryIP: "10.0.0.70",
            ipAddress: "10.0.0.70",
            subnet: "10.0.0.0/24",
            openPorts: [22],
            tags: [],
            beaconCount: 1,
            beacons: [
                {
                    id: "b-collab",
                    name: "beacon-collab",
                    principal: "www-data",
                    transport: SupportedTransports.GRPC,
                    interval: 5,
                    isOnline: true,
                    hostId: "h-collab",
                    hostName: "collab-01",
                },
            ],
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
            isReachable: true,
        };

        const ownUserHost: KnowledgeHostItem = {
            id: "h-own",
            hostId: "h-own",
            name: "alpha-own-01",
            hostname: "alpha-own-01.corp",
            primaryIP: "10.0.0.80",
            ipAddress: "10.0.0.80",
            subnet: "10.0.0.0/24",
            openPorts: [22],
            tags: [],
            beaconCount: 1,
            beacons: [
                {
                    id: "b-own",
                    name: "beacon-own",
                    principal: "CORP\\Administrator",
                    transport: SupportedTransports.GRPC,
                    interval: 5,
                    isOnline: true,
                    hostId: "h-own",
                    hostName: "alpha-own-01",
                },
            ],
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
            isReachable: true,
        };

        const winSystemHost: KnowledgeHostItem = {
            id: "h-win",
            hostId: "h-win",
            name: "win-dc-01",
            hostname: "win-dc-01.corp",
            primaryIP: "10.0.0.90",
            ipAddress: "10.0.0.90",
            subnet: "10.0.0.0/24",
            openPorts: [445],
            tags: [],
            beaconCount: 1,
            beacons: [
                {
                    id: "b-win",
                    name: "beacon-win",
                    principal: "NT AUTHORITY\\SYSTEM",
                    transport: SupportedTransports.GRPC,
                    interval: 5,
                    isOnline: true,
                    hostId: "h-win",
                    hostName: "win-dc-01",
                },
            ],
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
            isReachable: true,
        };

        const overviewExtraShells: KnowledgeShellItem[] = [
            {
                id: "60",
                createdAt: "2026-01-01T12:06:00Z",
                beaconId: "b-collab",
                beaconName: "beacon-collab",
                beaconPrincipal: "www-data",
                beaconOnline: true,
                isLive: true,
                ownerId: "u-diana",
                ownerName: "diana",
                hostId: "h-collab",
                hostName: "collab-01",
                isCurrentHost: false,
                activeUsers: [{ id: "u-diana", name: "diana" }],
            },
            {
                id: "70",
                createdAt: "2026-01-01T12:07:00Z",
                beaconId: "b-own",
                beaconName: "beacon-own",
                beaconPrincipal: "CORP\\Administrator",
                beaconOnline: true,
                isLive: true,
                ownerId: "u-me",
                ownerName: "kcarretto",
                hostId: "h-own",
                hostName: "alpha-own-01",
                isCurrentHost: false,
                activeUsers: [{ id: "u-me", name: "kcarretto" }],
            },
            {
                id: "71",
                createdAt: "2026-01-01T12:08:00Z",
                beaconId: "b-win",
                beaconName: "beacon-win",
                beaconPrincipal: "NT AUTHORITY\\SYSTEM",
                beaconOnline: true,
                isLive: true,
                ownerId: "u-me",
                ownerName: "kcarretto",
                hostId: "h-win",
                hostName: "win-dc-01",
                isCurrentHost: false,
                activeUsers: [],
            },
        ];

        const customProtocolPivot: ShellPivotItem = {
            id: "piv-socks-5",
            kind: "SOCKS",
            destination: "svc@10.0.0.50:1080",
            closedAt: null,
            data: "SOCKS5 listening on :1080\r\n",
            shellId: "50",
            hostId: "h-5",
        };

        const { container } = render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={[...sampleHosts, multiBeaconHost, collabHost, ownUserHost, winSystemHost]}
                shells={[...sampleShells, ...overviewExtraShells]}
                pivots={[...samplePivots, customProtocolPivot]}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                currentUserId="u-me"
                currentUserName="kcarretto"
                onSelectShell={onSelectShell}
                onCreateShellForHost={onCreateShellForHost}
                onSelectPivot={onSelectPivot}
                onOpenSshWithTarget={onOpenSshWithTarget}
            />
        );

        // Omits legacy dividers, subnets, raw host IPs, "Shell" word, and beacon rows
        expect(screen.queryByText(/hosts\s*·\s*\d+\s*pivots/i)).not.toBeInTheDocument();
        expect(screen.queryByText("Other Hosts")).not.toBeInTheDocument();
        expect(screen.queryByTestId("hosts-tree-other-hosts-divider")).not.toBeInTheDocument();
        expect(screen.queryByText("10.0.0.0/24")).not.toBeInTheDocument();
        expect(container.querySelectorAll(
                '[data-testid^="hosts-tree-beacon-"]:not([data-testid="hosts-tree-beacon-hosts-section"])'
            )).toHaveLength(0);
        expect(container.querySelectorAll('[data-testid^="hosts-tree-host-ip-"]')).toHaveLength(0);

        const hostsSection = screen.getByTestId("hosts-tree-beacon-hosts-section");
        const discoveredSection = screen.getByTestId("hosts-tree-network-hosts-section");

        // Current host card uses left purple border and privileged Zap badge
        const currentCard = screen.getByTestId("hosts-tree-host-curr-h-1");
        expect(currentCard).toHaveClass("border-l-2", "border-l-purple-400");
        expect(within(currentCard).getByLabelText("Privileged access")).toBeInTheDocument();

        const currentShellRow = screen.getByTestId("hosts-tree-shell-10");
        expect(currentCard).toContainElement(currentShellRow);
        expect(currentShellRow).not.toHaveTextContent(/\bShell\b/);
        expect(currentShellRow).toHaveTextContent("beacon-web");
        expect(currentShellRow).not.toHaveTextContent(/\bactive\b/i);
        expect(currentShellRow).toHaveAttribute("data-active", "true");
        expect(currentShellRow).toHaveClass("border-l-2", "border-l-purple-400");
        expect(screen.getByTestId("hosts-tree-shell-principal-10")).toHaveTextContent("root");
        expect(within(currentShellRow).getByAltText("alice")).toBeInTheDocument();
        expect(
            within(screen.getByTestId("hosts-tree-shell-60")).getByAltText("diana")
        ).toBeInTheDocument();
        const currentShellPivots = screen.getByTestId("hosts-tree-shell-pivots-10");
        expect(currentShellPivots).toHaveClass("ml-3", "pl-2.5", "border-l");
        expect(currentShellPivots).toContainElement(screen.getByTestId("hosts-tree-pivot-piv-pty-1"));

        expect(hostsSection).toContainElement(screen.getByTestId("hosts-tree-host-host-h-2"));
        const dbShellRow = screen.getByTestId("hosts-tree-shell-20");
        expect(hostsSection).toContainElement(dbShellRow);
        expect(dbShellRow).not.toHaveTextContent(/\bShell\b/);
        expect(screen.getByTestId("hosts-tree-shell-principal-20")).toHaveTextContent("postgres");
        // Offline beacon's closed shell ("21") is hidden in unfiltered Access view
        expect(screen.queryByTestId("hosts-tree-closed-shell-21")).not.toBeInTheDocument();

        // Zap badge renders ONLY on hosts with active root / SYSTEM / Administrator shells
        expect(
            within(screen.getByTestId("hosts-tree-host-host-h-5")).getByLabelText(
                "Privileged access"
            )
        ).toBeInTheDocument();
        expect(
            within(screen.getByTestId("hosts-tree-host-host-h-own")).getByLabelText(
                "Privileged access"
            )
        ).toBeInTheDocument();
        expect(
            within(screen.getByTestId("hosts-tree-host-host-h-win")).getByLabelText(
                "Privileged access"
            )
        ).toBeInTheDocument();
        expect(
            within(screen.getByTestId("hosts-tree-host-host-h-2")).queryByLabelText(
                "Privileged access"
            )
        ).not.toBeInTheDocument();
        expect(
            within(screen.getByTestId("hosts-tree-host-host-h-collab")).queryByLabelText(
                "Privileged access"
            )
        ).not.toBeInTheDocument();
        expect(
            within(screen.getByTestId("hosts-tree-host-host-nh-3")).queryByLabelText(
                "Privileged access"
            )
        ).not.toBeInTheDocument();

        // Pivot rows are indented under their parent shell, prioritize user@ip, omit "Pivot" text, and center protocol badge
        const dbShellPivots = screen.getByTestId("hosts-tree-shell-pivots-20");
        const sshPivotRow = screen.getByTestId("hosts-tree-pivot-piv-ssh-2");
        expect(dbShellPivots).toContainElement(sshPivotRow);
        expect(sshPivotRow).not.toHaveTextContent("#piv-ssh-2");
        expect(sshPivotRow).not.toHaveTextContent(/pivot/i);
        expect(sshPivotRow).toHaveTextContent("postgres@10.0.0.20:22");
        const sshProtocolBadge = screen.getByTestId("hosts-tree-pivot-protocol-piv-ssh-2");
        expect(sshProtocolBadge).toHaveTextContent("SSH");
        expect(sshProtocolBadge).toHaveClass(
            "inline-flex",
            "items-center",
            "justify-center",
            "leading-none"
        );
        const sshTargetSpan = screen.getByText("postgres@10.0.0.20:22");
        expect(
            sshTargetSpan.compareDocumentPosition(sshProtocolBadge) &
                Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy();

        const appShellPivots = screen.getByTestId("hosts-tree-shell-pivots-50");
        const socksPivotRow = screen.getByTestId("hosts-tree-pivot-piv-socks-5");
        expect(appShellPivots).toContainElement(socksPivotRow);
        expect(socksPivotRow).not.toHaveTextContent(/pivot/i);
        expect(socksPivotRow).toHaveTextContent("svc@10.0.0.50:1080");
        expect(screen.getByTestId("hosts-tree-pivot-protocol-piv-socks-5")).toHaveTextContent(
            "SOCKS"
        );

        expect(hostsSection).toContainElement(screen.getByTestId("hosts-tree-host-host-h-5"));
        expect(hostsSection).toContainElement(screen.getByTestId("hosts-tree-shell-50"));
        expect(screen.getByTestId("hosts-tree-shell-principal-50")).toHaveTextContent("root");
        expect(discoveredSection).toContainElement(
            screen.getByTestId("hosts-tree-host-host-nh-3")
        );

        // Closed toggle is hidden on non-current hosts when unfiltered and expands on current host
        expect(screen.queryByTestId("hosts-tree-toggle-closed-host-h-2")).not.toBeInTheDocument();
        const overviewCurrentToggle = screen.getByTestId("hosts-tree-toggle-closed-curr-h-1");
        expect(currentCard).toContainElement(overviewCurrentToggle);
        fireEvent.click(overviewCurrentToggle);
        expect(screen.getByTestId("hosts-tree-closed-pivot-piv-closed-pty")).toBeInTheDocument();
        fireEvent.click(overviewCurrentToggle);

        // Priority ordering in Hosts section: current host first, then active pivots (app-01, db-01) > other active users (collab-01) > active shells (alpha-own-01, win-dc-01) > beacon-only online hosts (bastion-01)
        const renderedBeaconHostIds = Array.from(
            hostsSection.querySelectorAll('[data-testid^="hosts-tree-host-"]')
        ).map((el) => el.getAttribute("data-testid"));
        expect(renderedBeaconHostIds).toEqual([
            "hosts-tree-host-curr-h-1",
            "hosts-tree-host-host-h-5",
            "hosts-tree-host-host-h-2",
            "hosts-tree-host-host-h-collab",
            "hosts-tree-host-host-h-own",
            "hosts-tree-host-host-h-win",
            "hosts-tree-host-host-h-multi",
        ]);

        // Searching by host IP narrows to matching shells/pivots without rendering any beacon rows
        fireEvent.click(screen.getByTestId("hosts-tree-filters-button"));
        fireEvent.change(screen.getByTestId("hosts-tree-filter-ip"), {
            target: { value: "10.0.0.20" },
        });
        expect(screen.getByTestId("hosts-tree-shell-20")).toBeInTheDocument();
        expect(screen.getByTestId("hosts-tree-pivot-piv-ssh-2")).toBeInTheDocument();
        expect(container.querySelectorAll(
                '[data-testid^="hosts-tree-beacon-"]:not([data-testid="hosts-tree-beacon-hosts-section"])'
            )).toHaveLength(0);
        fireEvent.click(screen.getByTestId("hosts-tree-filters-clear-all"));
        fireEvent.keyDown(screen.getByTestId("hosts-tree-filters-popover"), { key: "Escape" });

        // 1. Clicking bastion-01 (no shells yet) runs selectBestBeaconId behind the scenes -> root + gRPC beacon ("b-root-grpc")
        fireEvent.click(
            screen.getByTestId("hosts-tree-host-host-h-multi").querySelector("button")!
        );
        expect(onCreateShellForHost).toHaveBeenCalledWith({
            hostId: "h-multi",
            hostName: "bastion-01",
            beaconId: "b-root-grpc",
        });

        // 2. Clicking a host or live shell row navigates directly to that shell
        fireEvent.click(screen.getByTestId("hosts-tree-host-host-h-5").querySelector("button")!);
        expect(onSelectShell).toHaveBeenCalledWith("50");

        fireEvent.click(screen.getByTestId("hosts-tree-shell-20"));
        expect(onSelectShell).toHaveBeenCalledWith("20");

        // 3. Clicking a Discovered Host opens SSH modal
        fireEvent.click(screen.getByTestId("hosts-tree-host-host-nh-3").querySelector("button")!);
        expect(onOpenSshWithTarget).toHaveBeenCalledWith("10.0.0.30:22");

        // 4. Clicking a pivot or PTY calls onSelectPivot(pivot, pivot.shellId)
        fireEvent.click(screen.getByTestId("hosts-tree-pivot-piv-ssh-2"));
        expect(onSelectPivot).toHaveBeenCalledWith(
            expect.objectContaining({ id: "piv-ssh-2" }),
            "20"
        );

        fireEvent.click(screen.getByTestId("hosts-tree-shell-10"));
        expect(onSelectShell).toHaveBeenCalledWith("10");
    });

    it("supports light mode styling for Access header, active host card border, New Host/Credential buttons, and Filters popover", () => {
        const onAddCredential = vi.fn();
        render(
            <HostsTreeView
                theme="light"
                hosts={sampleHosts}
                shells={sampleShells}
                pivots={samplePivots}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                onAddHost={vi.fn()}
                onAddCredential={onAddCredential}
            />
        );

        const view = screen.getByTestId("hosts-tree-view");
        expect(view).toHaveAttribute("data-theme", "light");
        expect(view).toHaveClass("bg-white", "text-gray-900");
        expect(screen.getByTestId("hosts-tree-header-title")).toHaveClass("text-gray-900");
        expect(screen.getByTestId("hosts-tree-host-curr-h-1")).toHaveClass(
            "border-l-2",
            "border-l-purple-600"
        );
        expect(screen.getByTestId("hosts-tree-add-plus-icon")).toHaveClass("bg-white");
        expect(screen.getByTestId("hosts-tree-add-credential-plus-icon")).toHaveClass("bg-white");
        fireEvent.click(screen.getByTestId("hosts-tree-add-credential-button"));
        expect(onAddCredential).toHaveBeenCalledTimes(1);

        const filtersBtn = screen.getByTestId("hosts-tree-filters-button");
        expect(filtersBtn).toHaveClass("!text-gray-700", "border-gray-300");
        fireEvent.click(filtersBtn);
        expect(screen.getByTestId("hosts-tree-filters-popover")).toHaveClass("bg-white");
        expect(screen.getByTestId("hosts-tree-filter-name")).toHaveClass("bg-gray-50", "pl-7");
        expect(screen.getByTestId("hosts-tree-filter-icon-name")).toBeInTheDocument();
        expect(screen.getByTestId("hosts-tree-filter-icon-ip")).toBeInTheDocument();
        expect(screen.getByTestId("hosts-tree-filter-icon-input")).toBeInTheDocument();
        expect(screen.getByTestId("hosts-tree-filter-icon-output")).toBeInTheDocument();
    });

    it("filters across Quick Search, Name, IP, Input, and Output with AND semantics", () => {
        const extraTasks: ShellTaskItem[] = [
            {
                id: "ext-1",
                shellId: "20",
                createdAt: "2026-01-01T12:03:00Z",
                input: "user.info()",
                output: "uid=109(postgres)",
            },
        ];

        const baseSections = buildHostsTreeSections({
            hosts: sampleHosts,
            shells: sampleShells,
            pivots: samplePivots,
            currentHostBeacons: sampleCurrentHostBeacons,
            currentHostId: "h-1",
            currentHostName: "web-01",
            currentHostIp: "10.0.0.10",
            currentShellId: "10",
        });

        // Pure helper AND combination check: Name ("db-01") + Output ("uid=109")
        const combinedMatch = filterHostsTreeSections(
            baseSections,
            { name: "db-01", output: "uid=109" },
            extraTasks
        );
        expect(combinedMatch.currentHostNode).toBeNull();
        expect(combinedMatch.activePivotHosts).toHaveLength(1);
        expect(combinedMatch.activePivotHosts[0]?.activeShells.map((s) => s.id)).toEqual(["20"]);
        expect(combinedMatch.activePivotHosts[0]?.activePivots).toEqual([]);

        render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={sampleHosts}
                shells={sampleShells}
                pivots={samplePivots}
                currentHostBeacons={sampleCurrentHostBeacons}
                shellTasks={extraTasks}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                currentUserId="u-me"
                currentUserName="kcarretto"
            />
        );

        // Quick search filters inline by hostname or IP and keeps non-matching hosts hidden
        const quickSearch = screen.getByTestId("hosts-tree-quick-search");
        fireEvent.change(quickSearch, { target: { value: "fileserver" } });
        expect(screen.getByTestId("hosts-tree-host-host-nh-3")).toBeInTheDocument();
        expect(screen.queryByTestId("hosts-tree-host-curr-h-1")).not.toBeInTheDocument();
        fireEvent.click(screen.getByTestId("hosts-tree-quick-search-clear"));

        // Open Filters popover
        fireEvent.click(screen.getByTestId("hosts-tree-filters-button"));
        const nameInput = screen.getByTestId("hosts-tree-filter-name");
        const ipInput = screen.getByTestId("hosts-tree-filter-ip");
        const inputField = screen.getByTestId("hosts-tree-filter-input");
        const outputField = screen.getByTestId("hosts-tree-filter-output");

        // 1. Filter by Name ("db-01") AND Input ("psql -l"): reveals db-01 -> piv-ssh-2 only
        fireEvent.change(nameInput, { target: { value: "db-01" } });
        fireEvent.change(inputField, { target: { value: "psql -l" } });
        expect(screen.getByTestId("hosts-tree-filters-button")).toHaveTextContent("Filters (2)");
        expect(screen.getByTestId("hosts-tree-pivot-piv-ssh-2")).toBeInTheDocument();
        expect(screen.queryByTestId("hosts-tree-host-curr-h-1")).not.toBeInTheDocument();
        expect(screen.queryByTestId("hosts-tree-toggle-closed-host-h-2")).not.toBeInTheDocument();

        // Adding a non-matching Output breaks AND predicate -> empty search state
        fireEvent.change(outputField, { target: { value: "nonexistent-output" } });
        expect(screen.getByTestId("hosts-tree-empty-search")).toBeInTheDocument();

        // 2. Clear all, then filter by IP ("10.0.0.20") AND Output ("Linux db-01") -> reveals closed SSH transcript on db-01
        fireEvent.click(screen.getByTestId("hosts-tree-filters-clear-all"));
        expect(screen.getByTestId("hosts-tree-filters-button")).toHaveTextContent("Filters (0)");

        fireEvent.change(ipInput, { target: { value: "10.0.0.20" } });
        fireEvent.change(outputField, { target: { value: "Linux db-01" } });
        expect(screen.getByTestId("hosts-tree-toggle-closed-host-h-2")).toBeInTheDocument();
        expect(screen.getByTestId("hosts-tree-closed-pivot-piv-closed-ssh")).toHaveTextContent(
            "Transcript"
        );
        expect(screen.queryByTestId("hosts-tree-pivot-piv-ssh-2")).not.toBeInTheDocument();

        // 3. Filter closed PTY on current host by ANSI-stripped Output ("uid=0(root)")
        fireEvent.click(screen.getByTestId("hosts-tree-filters-clear-all"));
        fireEvent.change(outputField, { target: { value: "uid=0(root)" } });
        expect(screen.getByTestId("hosts-tree-closed-pivot-piv-closed-pty")).toHaveTextContent(
            "Transcript"
        );
        expect(screen.queryByTestId("hosts-tree-pivot-piv-pty-1")).not.toBeInTheDocument();

        // 4. Filter by Input ("file.list") -> reveals current host shell 10 task match
        fireEvent.click(screen.getByTestId("hosts-tree-filters-clear-all"));
        fireEvent.change(inputField, { target: { value: "file.list" } });
        expect(screen.getByTestId("hosts-tree-shell-10")).toBeInTheDocument();
        expect(screen.queryByTestId("hosts-tree-pivot-piv-pty-1")).not.toBeInTheDocument();

        // 5. Closed shells on non-current hosts remain hidden even when searching ("audit_admin")
        fireEvent.click(screen.getByTestId("hosts-tree-filters-clear-all"));
        fireEvent.change(outputField, { target: { value: "audit_admin" } });
        expect(screen.queryByTestId("hosts-tree-toggle-closed-host-h-2")).not.toBeInTheDocument();
        expect(screen.queryByTestId("hosts-tree-closed-shell-21")).not.toBeInTheDocument();

        // 6. Filtering by Name ("beacon-app") isolates app-01, then Clear restores all hosts
        fireEvent.click(screen.getByTestId("hosts-tree-filters-clear-all"));
        fireEvent.change(nameInput, { target: { value: "beacon-app" } });
        expect(screen.getByTestId("hosts-tree-host-host-h-5")).toBeInTheDocument();
        expect(screen.queryByTestId("hosts-tree-host-curr-h-1")).not.toBeInTheDocument();
        fireEvent.click(screen.getByTestId("hosts-tree-clear-search"));
        expect(screen.getByTestId("hosts-tree-host-curr-h-1")).toBeInTheDocument();
    });

    it("surfaces active pivot targets without duplicating NetworkHosts in availablePivotHosts", () => {
        const secondaryDbNetHost: KnowledgeHostItem = {
            id: "nh-db-nic2",
            hostId: "h-2",
            networkHostId: "nh-db-nic2",
            name: "db-01-nic2",
            hostname: "db-01-nic2.corp",
            primaryIP: "10.0.10.20",
            ipAddress: "10.0.10.20",
            subnet: "10.0.10.0/24",
            openPorts: [22],
            tags: [],
            beaconCount: 0,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: false,
            isReachable: true,
        };

        const activeIpPivotToFileserver: ShellPivotItem = {
            id: "piv-fileserver-ip",
            kind: "SSH",
            destination: "ops@10.0.0.30:22",
            closedAt: null,
            data: "ops@fileserver:~$ id\r\n",
            shellId: "10",
            hostId: "h-1",
        };

        const activeFqdnPivotToFileserver: ShellPivotItem = {
            id: "piv-fileserver-fqdn",
            kind: "SSH",
            destination: "ops@fileserver.corp:22",
            activeTarget: "ops@fileserver:22",
            closedAt: null,
            data: "ops@fileserver:~$ ls\r\n",
            shellId: "10",
            hostId: "h-1",
        };

        const sectionsWithIpPivot = buildHostsTreeSections({
            hosts: [...sampleHosts, secondaryDbNetHost],
            shells: sampleShells,
            pivots: [...samplePivots, activeIpPivotToFileserver],
            currentHostBeacons: sampleCurrentHostBeacons,
            currentHostId: "h-1",
            currentHostName: "web-01",
            currentHostIp: "10.0.0.10",
            currentShellId: "10",
        });

        expect(sectionsWithIpPivot.availablePivotHosts.map((n) => n.name)).toEqual([
            "unreachable-ext",
        ]);
        expect(sectionsWithIpPivot.activePivotHosts.map((n) => n.name)).toEqual([
            "db-01",
            "fileserver",
        ]);

        const { rerender } = render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={[...sampleHosts, secondaryDbNetHost]}
                shells={sampleShells}
                pivots={[...samplePivots, activeIpPivotToFileserver]}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
            />
        );

        // Outgoing pivot shows on the current host card AND fileserver card renders once in Discovered Hosts with its pivot
        const currentCard = screen.getByTestId("hosts-tree-host-curr-h-1");
        const discoveredSection = screen.getByTestId("hosts-tree-network-hosts-section");
        expect(
            screen.queryByTestId("hosts-tree-host-host-nh-db-nic2")
        ).not.toBeInTheDocument();
        expect(
            within(currentCard).getByTestId("hosts-tree-pivot-piv-fileserver-ip")
        ).toBeInTheDocument();
        expect(
            within(discoveredSection).getByTestId("hosts-tree-pivot-piv-fileserver-ip")
        ).toBeInTheDocument();

        // Also works when active pivot matches via FQDN/activeTarget instead of IP
        rerender(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={[...sampleHosts, secondaryDbNetHost]}
                shells={sampleShells}
                pivots={[...samplePivots, activeFqdnPivotToFileserver]}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
            />
        );

        expect(
            screen.getAllByTestId("hosts-tree-pivot-piv-fileserver-fqdn").length
        ).toBeGreaterThanOrEqual(1);
    });

    it("shows a terminal Open PTY button on the current host when no active PTY exists, disabled with tooltip when no portal is open", () => {
        const onOpenPty = vi.fn();
        const pivotsWithoutActivePty = samplePivots.filter((p) => p.id !== "piv-pty-1");

        // 1. Active PTY present -> button is NOT shown
        const { rerender } = render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={sampleHosts}
                shells={sampleShells}
                pivots={samplePivots}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                portalOpen={true}
                onOpenPty={onOpenPty}
            />
        );
        expect(screen.queryByTestId("hosts-tree-open-pty-button")).not.toBeInTheDocument();

        // 2. No active PTY & portal open -> enabled terminal button opens PTY without toggling closed section
        rerender(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={sampleHosts}
                shells={sampleShells}
                pivots={pivotsWithoutActivePty}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                portalOpen={true}
                onOpenPty={onOpenPty}
            />
        );
        const currentCard = screen.getByTestId("hosts-tree-host-curr-h-1");
        const enabledBtn = screen.getByTestId("hosts-tree-open-pty-button");
        expect(currentCard).toContainElement(enabledBtn);
        expect(enabledBtn).toBeEnabled();
        expect(enabledBtn.querySelector("svg")).toBeInTheDocument();
        expect(enabledBtn.closest("[title]")?.getAttribute("title")).toBe("Open PTY");

        fireEvent.click(enabledBtn);
        expect(onOpenPty).toHaveBeenCalledTimes(1);
        expect(
            screen.queryByTestId("hosts-tree-closed-pivot-piv-closed-pty")
        ).not.toBeInTheDocument();

        // 3. No active PTY & no open portal (async mode) -> disabled greyed-out button with instructional tooltip
        onOpenPty.mockClear();
        rerender(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={sampleHosts}
                shells={sampleShells}
                pivots={pivotsWithoutActivePty}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                portalOpen={false}
                onOpenPty={onOpenPty}
            />
        );
        const disabledBtn = screen.getByTestId("hosts-tree-open-pty-button");
        expect(disabledBtn).toBeDisabled();
        expect(disabledBtn).toHaveClass("opacity-50", "cursor-not-allowed");
        expect(disabledBtn.closest("[title]")?.getAttribute("title")).toBe(
            "PTY unavailable in async mode, please create a portal first."
        );

        fireEvent.click(disabledBtn);
        expect(onOpenPty).not.toHaveBeenCalled();

        // 4. Light mode also renders disabled styling properly
        rerender(
            <HostsTreeView
                theme="light"
                hosts={sampleHosts}
                shells={sampleShells}
                pivots={pivotsWithoutActivePty}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
                portalOpen={false}
                onOpenPty={onOpenPty}
            />
        );
        const lightDisabledBtn = screen.getByTestId("hosts-tree-open-pty-button");
        expect(lightDisabledBtn).toBeDisabled();
        expect(lightDisabledBtn).toHaveClass("text-gray-400", "opacity-50", "cursor-not-allowed");
    });

    it("keeps newly created cross-subnet NetworkHosts visible in Discovered Hosts before and after reload", () => {
        // Simulates GET_WORKSPACE_HOSTS response after page refresh / refetchWorkspace:
        // active host is on 10.0.0.0/24 while newly created host is on 192.168.50.0/24 with no shared Network
        const refreshedKnowledgeData = {
            hosts: {
                edges: [
                    {
                        node: {
                            id: "h-1",
                            name: "web-01",
                            primaryIP: "10.0.0.10",
                            platform: "Linux",
                            beacons: {
                                edges: [
                                    {
                                        node: {
                                            id: "b-1",
                                            name: "beacon-web",
                                            principal: "root",
                                            transport: SupportedTransports.GRPC,
                                            lastSeenAt: "2099-01-01T00:00:00Z",
                                        },
                                    },
                                ],
                            },
                            tags: { edges: [] },
                            networks: { edges: [] },
                        },
                    },
                ],
            },
            networkHosts: {
                edges: [
                    {
                        node: {
                            id: "nh-new-cross",
                            name: "vault-01",
                            hostname: "vault-01.remote",
                            ipAddress: "192.168.50.25",
                            subnet: "192.168.50.0/24",
                            openPorts: [22, 8200],
                            host: null,
                            networks: { edges: [] },
                            credentials: { edges: [] },
                        },
                    },
                ],
            },
            networks: { edges: [] },
            portals: { edges: [] },
        };

        const unifiedAfterRefresh = buildUnifiedGraphData({
            currentHostNode: refreshedKnowledgeData.hosts.edges[0].node,
            hostId: "h-1",
            currentShellId: "10",
            currentHostTags: [],
            currentShellPivots: [],
            knowledgeData: refreshedKnowledgeData,
        });

        const refreshedCrossSubnetHost = unifiedAfterRefresh.networkHosts.find(
            (h) => h.networkHostId === "nh-new-cross"
        );
        expect(refreshedCrossSubnetHost).toBeDefined();
        expect(refreshedCrossSubnetHost?.isReachable).toBe(false);

        // 1. Optimistic save immediately shows the host
        const optimisticHost: KnowledgeHostItem = {
            ...refreshedCrossSubnetHost!,
            isReachable: true,
        };
        const { rerender } = render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={[unifiedAfterRefresh.networkHosts[0], optimisticHost]}
                shells={sampleShells}
                pivots={[]}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
            />
        );

        const discoveredInitial = screen.getByTestId("hosts-tree-network-hosts-section");
        expect(discoveredInitial).toHaveTextContent("vault-01");

        // 2. Post-refetch / page reload where buildUnifiedGraphData marks cross-subnet host isReachable: false
        rerender(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={unifiedAfterRefresh.networkHosts}
                shells={sampleShells}
                pivots={[]}
                currentHostBeacons={sampleCurrentHostBeacons}
                currentHostId="h-1"
                currentHostName="web-01"
                currentHostIp="10.0.0.10"
                currentShellId="10"
            />
        );

        const discoveredAfterReload = screen.getByTestId("hosts-tree-network-hosts-section");
        expect(
            within(discoveredAfterReload).getByTestId("hosts-tree-host-host-nh-nh-new-cross")
        ).toHaveTextContent("vault-01");
        fireEvent.change(screen.getByTestId("hosts-tree-quick-search"), {
            target: { value: "192.168.50.25" },
        });
        expect(
            within(screen.getByTestId("hosts-tree-network-hosts-section")).getByTestId(
                "hosts-tree-host-host-nh-nh-new-cross"
            )
        ).toHaveTextContent("vault-01");

        // 3. Still counts and shows created hosts when no current host is focused
        const sectionsWithoutCurrent = buildHostsTreeSections({
            hosts: unifiedAfterRefresh.networkHosts,
            shells: [],
            pivots: [],
        });
        expect(sectionsWithoutCurrent.availablePivotHosts.map((n) => n.name)).toContain(
            "vault-01"
        );
        expect(sectionsWithoutCurrent.visibleHostCount).toBe(2);
    });

    it("displays all reachable and unreachable hosts and groups active shells, PTYs, and pivots at the top", () => {
        const zShellHost: KnowledgeHostItem = {
            id: "h-z-shell",
            hostId: "h-z-shell",
            name: "z-shell-host",
            primaryIP: "172.16.10.20",
            ipAddress: "172.16.10.20",
            tags: [],
            beaconCount: 1,
            beacons: [
                {
                    id: "b-z-shell",
                    name: "b-z-shell",
                    principal: "ubuntu",
                    isOnline: true,
                    hostId: "h-z-shell",
                    hostName: "z-shell-host",
                },
            ],
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: false,
            isReachable: false,
        };
        const yPtyHost: KnowledgeHostItem = {
            id: "h-y-pty",
            hostId: "h-y-pty",
            name: "y-pty-host",
            primaryIP: "172.16.20.30",
            ipAddress: "172.16.20.30",
            tags: [],
            beaconCount: 1,
            beacons: [
                {
                    id: "b-y-pty",
                    name: "b-y-pty",
                    principal: "root",
                    isOnline: true,
                    hostId: "h-y-pty",
                    hostName: "y-pty-host",
                },
            ],
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: false,
            isReachable: false,
        };
        const aBeaconOnlyHost: KnowledgeHostItem = {
            id: "h-a-idle",
            hostId: "h-a-idle",
            name: "a-idle-beacon-host",
            primaryIP: "10.0.0.55",
            ipAddress: "10.0.0.55",
            tags: [],
            beaconCount: 1,
            beacons: [
                {
                    id: "b-a-idle",
                    name: "b-a-idle",
                    principal: "root",
                    isOnline: true,
                    hostId: "h-a-idle",
                    hostName: "a-idle-beacon-host",
                },
            ],
            hasOnlineBeacon: true,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
            isReachable: true,
        };
        const zDiscoveredPivoted: KnowledgeHostItem = {
            id: "nh-z-piv",
            networkHostId: "nh-z-piv",
            name: "z-remote-pivoted",
            ipAddress: "192.168.77.10",
            subnet: "192.168.77.0/24",
            tags: [],
            beaconCount: 0,
            beacons: [],
            hasOnlineBeacon: false,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: false,
            isReachable: false,
        };
        const aDiscoveredIdle: KnowledgeHostItem = {
            id: "nh-a-idle",
            networkHostId: "nh-a-idle",
            name: "a-local-idle",
            ipAddress: "10.0.0.88",
            subnet: "10.0.0.0/24",
            tags: [],
            beaconCount: 0,
            beacons: [],
            hasOnlineBeacon: false,
            credentials: [],
            credentialCount: 0,
            isCurrentHost: false,
            sharedTags: [],
            sameSubnet: true,
            isReachable: true,
        };

        render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={[zShellHost, yPtyHost, aBeaconOnlyHost, zDiscoveredPivoted, aDiscoveredIdle]}
                shells={[
                    {
                        id: "shell-z",
                        createdAt: "2026-01-01T12:00:00Z",
                        beaconId: "b-z-shell",
                        beaconName: "b-z-shell",
                        beaconPrincipal: "ubuntu",
                        beaconOnline: true,
                        isLive: true,
                        hostId: "h-z-shell",
                        hostName: "z-shell-host",
                    },
                    {
                        id: "shell-y",
                        createdAt: "2026-01-01T12:00:00Z",
                        beaconId: "b-y-pty",
                        beaconName: "b-y-pty",
                        beaconPrincipal: "root",
                        beaconOnline: true,
                        isLive: true,
                        hostId: "h-y-pty",
                        hostName: "y-pty-host",
                    },
                ]}
                pivots={[
                    {
                        id: "piv-y-pty",
                        kind: "PTY",
                        destination: "pty",
                        closedAt: null,
                        shellId: "shell-y",
                        hostId: "h-y-pty",
                    },
                    {
                        id: "piv-z-ssh",
                        kind: "SSH",
                        destination: "ops@192.168.77.10:22",
                        closedAt: null,
                        shellId: "shell-z",
                        hostId: "h-z-shell",
                    },
                ]}
            />
        );

        const hostsSection = screen.getByTestId("hosts-tree-beacon-hosts-section");
        const renderedHosts = Array.from(
            hostsSection.querySelectorAll('[data-testid^="hosts-tree-host-"]')
        ).map((el) => el.getAttribute("data-testid"));
        expect(renderedHosts).toEqual([
            "hosts-tree-host-host-h-y-pty",
            "hosts-tree-host-host-h-z-shell",
            "hosts-tree-host-host-h-a-idle",
        ]);

        const discoveredSection = screen.getByTestId("hosts-tree-network-hosts-section");
        const renderedDiscovered = Array.from(
            discoveredSection.querySelectorAll('[data-testid^="hosts-tree-host-"]')
        ).map((el) => el.getAttribute("data-testid"));
        expect(renderedDiscovered).toEqual([
            "hosts-tree-host-host-nh-z-piv",
            "hosts-tree-host-host-nh-a-idle",
        ]);
    });

    it("preserves distinct NAT hosts sharing externalIP and hostname as well as new NetworkHosts with the same hostname", () => {
        const now = Date.now();
        const futureIso = new Date(now + 120_000).toISOString();
        const currentHost = {
            id: "h-bastion",
            name: "bastion",
            primaryIP: "10.0.0.1",
            externalIP: "198.51.100.1",
            platform: "PLATFORM_LINUX",
            lastSeenAt: futureIso,
            tags: { edges: [] },
            beacons: { edges: [] },
            credentials: { edges: [] },
        };

        const graph = buildUnifiedGraphData({
            currentHostNode: currentHost,
            hostId: "h-bastion",
            currentShellId: "1",
            currentHostTags: [],
            currentShellPivots: [],
            knowledgeData: {
                currentHost,
                hosts: {
                    edges: [
                        { node: currentHost },
                        {
                            node: {
                                id: "h-nat-1",
                                name: "ubuntu",
                                primaryIP: "10.0.0.10",
                                externalIP: "203.0.113.1",
                                platform: "PLATFORM_LINUX",
                                lastSeenAt: futureIso,
                                tags: { edges: [] },
                                credentials: { edges: [] },
                                beacons: {
                                    totalCount: 1,
                                    edges: [
                                        {
                                            node: {
                                                id: "b-nat-1",
                                                name: "b-nat-1",
                                                principal: "ubuntu",
                                                transport: "TRANSPORT_HTTP1",
                                                nextSeenAt: futureIso,
                                                interval: 60,
                                                shells: { edges: [] },
                                            },
                                        },
                                    ],
                                },
                            },
                        },
                        {
                            node: {
                                id: "h-nat-2",
                                name: "ubuntu",
                                primaryIP: "10.0.0.11",
                                externalIP: "203.0.113.1",
                                platform: "PLATFORM_LINUX",
                                lastSeenAt: futureIso,
                                tags: { edges: [] },
                                credentials: { edges: [] },
                                beacons: {
                                    totalCount: 1,
                                    edges: [
                                        {
                                            node: {
                                                id: "b-nat-2",
                                                name: "b-nat-2",
                                                principal: "ubuntu",
                                                transport: "TRANSPORT_HTTP1",
                                                nextSeenAt: futureIso,
                                                interval: 60,
                                                shells: { edges: [] },
                                            },
                                        },
                                    ],
                                },
                            },
                        },
                    ],
                },
                networkHosts: {
                    edges: [
                        {
                            node: {
                                id: "99",
                                name: "ubuntu",
                                hostname: "ubuntu",
                                ipAddress: "10.0.0.99",
                                subnet: "10.0.0.0/24",
                                openPorts: [22],
                                credentials: { edges: [] },
                                networks: { edges: [] },
                            },
                        },
                    ],
                },
            },
        });

        render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={graph.networkHosts}
                shells={graph.hostShells}
                pivots={graph.nearbyPivots}
                currentHostId="h-bastion"
                currentHostName="bastion"
                currentHostIp="10.0.0.1"
            />
        );

        expect(screen.getByTestId("hosts-tree-host-host-h-nat-1")).toBeInTheDocument();
        expect(screen.getByTestId("hosts-tree-host-host-h-nat-2")).toBeInTheDocument();
        expect(screen.getByTestId("hosts-tree-host-host-nh-99")).toBeInTheDocument();
    });

    it("moves the currently focused session to the top of its host list and marks it with a purple left border instead of 'active' text", () => {
        const shells = [
            {
                id: "s-1",
                createdAt: "2026-01-01T10:00:00Z",
                beaconId: "b-1",
                beaconName: "beacon-alpha",
                beaconPrincipal: "alice",
                beaconOnline: true,
                isLive: true,
                hostId: "h-1",
                hostName: "bastion-01",
            },
            {
                id: "s-2",
                createdAt: "2026-01-01T11:00:00Z",
                beaconId: "b-2",
                beaconName: "beacon-beta",
                beaconPrincipal: "root",
                beaconOnline: true,
                isLive: true,
                hostId: "h-1",
                hostName: "bastion-01",
            },
        ];

        const pivots = [
            {
                id: "piv-1",
                kind: "SSH",
                destination: "ops@10.0.0.5:22",
                closedAt: null,
                shellId: "s-1",
                hostId: "h-1",
            },
            {
                id: "piv-2",
                kind: "PTY",
                destination: "pty",
                closedAt: null,
                shellId: "s-1",
                hostId: "h-1",
            },
        ];

        const { rerender } = render(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={sampleHosts}
                shells={shells}
                pivots={pivots}
                currentHostId="h-1"
                currentHostName="bastion-01"
                currentHostIp="10.0.0.10"
                currentShellId="s-2"
            />
        );

        const currentCard = screen.getByTestId("hosts-tree-host-curr-h-1");
        const renderedShells = Array.from(
            currentCard.querySelectorAll('[data-testid^="hosts-tree-shell-"]:not([data-testid^="hosts-tree-shell-principal-"]):not([data-testid^="hosts-tree-shell-avatars"]):not([data-testid^="hosts-tree-shell-pivots-"])')
        ).map((el) => el.getAttribute("data-testid"));

        // s-2 was second in shells array, now moved to the top!
        expect(renderedShells).toEqual(["hosts-tree-shell-s-2", "hosts-tree-shell-s-1"]);
        const focusedShellRow = screen.getByTestId("hosts-tree-shell-s-2");
        expect(focusedShellRow).not.toHaveTextContent(/\bactive\b/i);
        expect(focusedShellRow).toHaveAttribute("data-active", "true");
        expect(focusedShellRow).toHaveClass("border-l-2", "border-l-purple-400");
        expect(screen.getByTestId("hosts-tree-shell-s-1")).not.toHaveClass("border-l-purple-400");

        // When focus switches to piv-2 under s-1, s-1 + piv-2 move to the top and piv-2 gets the purple left border
        rerender(
            <HostsTreeDrawer
                isOpen={true}
                onClose={vi.fn()}
                hosts={sampleHosts}
                shells={shells}
                pivots={pivots}
                currentHostId="h-1"
                currentHostName="bastion-01"
                currentHostIp="10.0.0.10"
                currentShellId="s-1"
                currentPivotId="piv-2"
            />
        );

        const reorderedShells = Array.from(
            currentCard.querySelectorAll('[data-testid^="hosts-tree-shell-"]:not([data-testid^="hosts-tree-shell-principal-"]):not([data-testid^="hosts-tree-shell-avatars"]):not([data-testid^="hosts-tree-shell-pivots-"])')
        ).map((el) => el.getAttribute("data-testid"));
        expect(reorderedShells).toEqual(["hosts-tree-shell-s-1", "hosts-tree-shell-s-2"]);

        const reorderedPivots = Array.from(
            screen
                .getByTestId("hosts-tree-shell-pivots-s-1")
                .querySelectorAll('[data-testid^="hosts-tree-pivot-"]:not([data-testid^="hosts-tree-pivot-protocol-"])')
        ).map((el) => el.getAttribute("data-testid"));
        expect(reorderedPivots).toEqual(["hosts-tree-pivot-piv-2", "hosts-tree-pivot-piv-1"]);
        expect(screen.getByTestId("hosts-tree-pivot-piv-2")).toHaveAttribute("data-active", "true");
        expect(screen.getByTestId("hosts-tree-pivot-piv-2")).toHaveClass(
            "border-l-2",
            "border-l-purple-400"
        );
    });
});
