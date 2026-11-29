import React from "react";
import fs from "fs";
import path from "path";
import { ChakraProvider } from "@chakra-ui/react";
import { MockedProvider } from "@apollo/client/testing";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";

vi.mock("../ShellTerminalInstance", () => ({
  __esModule: true,
  default: ({ shellId }: { shellId: string }) => (
    <div data-testid={`mock-terminal-${shellId}`}>Terminal #{shellId}</div>
  ),
  ShellTelemetryBridge: () => null,
}));

vi.mock("../../utils/eldritchLsp", () => ({
  __esModule: true,
  DEFAULT_RC_ALIASES_SCRIPT: "",
  registerUserSymbolsFromCode: vi.fn(),
  stdlibRegistry: {
    getAllModuleNames: () => [],
    getModuleFunctions: () => [],
  },
  ELDRITCH_KEYWORDS: [],
  ELDRITCH_BUILTINS: [],
  ELDRITCH_BOOLEANS: [],
  ELDRITCH_MODULES: [],
  DEPRECATED_STDLIB_FUNCTIONS: [],
  analyzeEldritchCode: () => [],
  completeEldritchCode: () => [],
  getEldritchSignatureHelp: () => null,
  getUserDefinedFunctions: () => [],
  getUserDefinedVariables: () => [],
  clearUserDefinedSymbols: vi.fn(),
}));

import { AuthorizationContext } from "../../../../context/AuthorizationContext";
import Shell from "../../index";
import {
  CREATE_NETWORK_HOST_MUTATION,
  GET_SHELL,
  GET_SHELL_TOMES,
  GET_WORKSPACE_HOSTS,
} from "../../graphql";
import {
  HostClusterGroup,
  parseNetworkHostDraftFromQuery,
} from "../../utils/workspaceClusterUtils";
import HostClusterBar, { HostClusterBarProps } from "../HostClusterBar";
import HostPlatformIcon from "../HostPlatformIcon";

describe("parseNetworkHostDraftFromQuery", () => {
  it("detects IPv4, IPv4:port, IPv6, bracketed IPv6, and hostnames accurately", () => {
    expect(parseNetworkHostDraftFromQuery("10.9.9.9")).toEqual({
      kind: "ip",
      rawQuery: "10.9.9.9",
      ipAddress: "10.9.9.9",
      name: "",
      openPorts: [],
    });

    expect(parseNetworkHostDraftFromQuery("192.168.50.10:2222")).toEqual({
      kind: "ip",
      rawQuery: "192.168.50.10:2222",
      ipAddress: "192.168.50.10",
      name: "",
      openPorts: [2222],
    });

    expect(parseNetworkHostDraftFromQuery("fd00::42")).toEqual({
      kind: "ip",
      rawQuery: "fd00::42",
      ipAddress: "fd00::42",
      name: "",
      openPorts: [],
    });

    expect(parseNetworkHostDraftFromQuery("[fe80::1]:22")).toEqual({
      kind: "ip",
      rawQuery: "[fe80::1]:22",
      ipAddress: "fe80::1",
      name: "",
      openPorts: [22],
    });

    expect(parseNetworkHostDraftFromQuery("dc-01.corp.local")).toEqual({
      kind: "hostname",
      rawQuery: "dc-01.corp.local",
      ipAddress: "",
      name: "dc-01.corp.local",
      openPorts: [],
    });

    expect(parseNetworkHostDraftFromQuery("edge-gw:8443")).toEqual({
      kind: "hostname",
      rawQuery: "edge-gw:8443",
      ipAddress: "",
      name: "edge-gw",
      openPorts: [8443],
    });

    expect(parseNetworkHostDraftFromQuery("999.1.1.1")).toEqual({
      kind: "hostname",
      rawQuery: "999.1.1.1",
      ipAddress: "",
      name: "999.1.1.1",
      openPorts: [],
    });

    expect(parseNetworkHostDraftFromQuery("   ")).toEqual({
      kind: "hostname",
      rawQuery: "",
      ipAddress: "",
      name: "",
      openPorts: [],
    });
  });
});

describe("HostPlatformIcon Linux SVG rendering", () => {
  it("renders a crisp FontAwesome Tux Linux icon instead of a thick-stroked blob", () => {
    const { container } = render(<HostPlatformIcon platform="PLATFORM_LINUX" />);
    const svg = container.querySelector("svg");
    expect(svg).toBeInTheDocument();
    expect(svg).toHaveAttribute("aria-label", "Linux");
    // FontAwesome SVG paths render filled silhouette shapes without strokeWidth="24"
    expect(svg?.getAttribute("stroke-width")).not.toBe("24");
    const pathEl = svg?.querySelector("path");
    expect(pathEl).toBeInTheDocument();
  });
});

describe("HostClusterBar fixed + button, scrollbar hiding, and unmatched NetworkHost creation", () => {
  const sampleClusters: HostClusterGroup[] = [
    {
      hostId: "h-1",
      hostName: "web-01",
      hostIp: "10.0.0.10",
      platform: "PLATFORM_LINUX",
      privileged: true,
      tabs: [
        {
          id: "shell:s-1",
          kind: "shell",
          hostId: "h-1",
          hostName: "web-01",
          hostIp: "10.0.0.10",
          platform: "PLATFORM_LINUX",
          beaconId: "b-1",
          beaconName: "beacon-web",
          principal: "root",
          privileged: true,
          shellId: "s-1",
        },
      ],
      displayedTab: {
        id: "shell:s-1",
        kind: "shell",
        hostId: "h-1",
        hostName: "web-01",
        hostIp: "10.0.0.10",
        platform: "PLATFORM_LINUX",
        beaconId: "b-1",
        beaconName: "beacon-web",
        principal: "root",
        privileged: true,
        shellId: "s-1",
      },
      isActiveCluster: true,
    },
  ];

  const baseProps: HostClusterBarProps = {
    clusters: sampleClusters,
    activeTabId: "shell:s-1",
    revealTabIdRef: React.createRef<string | null>(),
    launcherOptions: [
      {
        beaconId: "b-1",
        beaconName: "beacon-web",
        hostId: "h-1",
        hostName: "web-01",
        hostIp: "10.0.0.10",
        platform: "PLATFORM_LINUX",
        principal: "root",
        privileged: true,
        transport: "TRANSPORT_HTTP1",
        offline: false,
        existingShellId: "s-1",
      },
    ],
    pivotHosts: [],
    openShellIds: new Set(["s-1"]),
    closingTabIds: [],
    editingTabId: null,
    editingTabTitle: "",
    editInputRef: React.createRef<HTMLInputElement>(),
    onChangeEditingTitle: vi.fn(),
    onCommitRename: vi.fn(),
    onCancelRename: vi.fn(),
    onStartRename: vi.fn(),
    onFocusTab: vi.fn(),
    onCloseTab: vi.fn(),
    onReorderHosts: vi.fn(),
    onSelectLauncherBeacon: vi.fn(),
    onSelectLauncherPty: vi.fn(),
  };

  it("keeps the + button pinned to the right of tabs outside the horizontally scrolling strip and hides scrollbars", () => {
    render(<HostClusterBar {...baseProps} />);
    const plusBtn = screen.getByTestId("open-launcher-btn");
    const strip = screen.getByTestId("host-clusters-strip");

    expect(strip.contains(plusBtn)).toBe(false);
    expect(strip.className).toContain("max-w-max");
    expect(plusBtn.parentElement?.className).toContain("shrink-0");
    // + button follows #host-clusters-strip in DOM order
    expect(
      strip.compareDocumentPosition(plusBtn) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    expect(strip.className).toContain("no-scrollbar");
    const styleCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/style.css"),
      "utf-8"
    );
    expect(styleCss).toContain(".no-scrollbar");
    expect(styleCss).toContain("scrollbar-width: none");
    expect(styleCss).toContain(".no-scrollbar::-webkit-scrollbar");
    expect(styleCss).toContain(".stage-card-enter");
  });

  it("shows a Create NetworkHost menu item when no launcher option matches and sends IP or hostname draft", () => {
    const onCreateNetworkHost = vi.fn();
    render(
      <HostClusterBar
        {...baseProps}
        onCreateNetworkHost={onCreateNetworkHost}
      />
    );

    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    const searchInput = screen.getByLabelText("Search hosts or beacons");

    // 1. Unmatched IPv4
    fireEvent.change(searchInput, { target: { value: "10.9.9.9:22" } });
    const createBtn = screen.getByTestId("launcher-create-network-host");
    expect(createBtn).toHaveTextContent("Create NetworkHost 10.9.9.9:22");
    expect(createBtn).toHaveTextContent("IP: 10.9.9.9");

    fireEvent.click(createBtn);
    expect(onCreateNetworkHost).toHaveBeenCalledWith({
      kind: "ip",
      rawQuery: "10.9.9.9:22",
      ipAddress: "10.9.9.9",
      name: "",
      openPorts: [22],
    });

    // 2. Unmatched hostname
    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    fireEvent.change(screen.getByLabelText("Search hosts or beacons"), {
      target: { value: "jumpbox-01.internal" },
    });
    const createHostBtn = screen.getByTestId("launcher-create-network-host");
    expect(createHostBtn).toHaveTextContent("Hostname: jumpbox-01.internal");

    fireEvent.click(createHostBtn);
    expect(onCreateNetworkHost).toHaveBeenCalledWith({
      kind: "hostname",
      rawQuery: "jumpbox-01.internal",
      ipAddress: "",
      name: "jumpbox-01.internal",
      openPorts: [],
    });
  });
});

describe("Shell workspace + launcher NetworkHost creation flow", () => {
  it("opens pre-populated HostModal for an unmatched IP and adds the created NetworkHost to the Pivot launcher", async () => {
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const workspaceHostsResult = {
      data: {
        hosts: {
          totalCount: 1,
          edges: [
            {
              node: {
                id: "h-1",
                name: "web-01",
                primaryIP: "10.0.0.10",
                externalIP: "",
                platform: "PLATFORM_LINUX",
                lastSeenAt: futureIso,
                tags: { edges: [] },
                credentials: { totalCount: 0, edges: [] },
                files: { totalCount: 0, edges: [] },
                beacons: {
                  totalCount: 1,
                  edges: [
                    {
                      node: {
                        id: "b-1",
                        name: "beacon-web",
                        principal: "root",
                        transport: "TRANSPORT_HTTP1",
                        lastSeenAt: futureIso,
                        nextSeenAt: futureIso,
                        interval: 30,
                        shells: {
                          edges: [
                            {
                              node: {
                                id: "shell-1",
                                createdAt: "2026-01-01T00:00:00Z",
                                closedAt: null,
                                portals: [{ id: "101", closedAt: null }],
                                owner: { id: "u-1", name: "alice" },
                                activeUsers: { edges: [] },
                                pivots: { edges: [] },
                                shellTasks: { edges: [] },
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
        networkHosts: { totalCount: 0, edges: [] },
        networks: { totalCount: 0, edges: [] },
      },
    };

    const mocks = [
      {
        request: { query: GET_WORKSPACE_HOSTS },
        result: workspaceHostsResult,
      },
      {
        request: { query: GET_WORKSPACE_HOSTS },
        result: workspaceHostsResult,
      },
      {
        request: { query: GET_SHELL_TOMES },
        result: { data: { tomes: { edges: [] } } },
      },
      {
        request: { query: GET_SHELL, variables: { id: "shell-1" } },
        result: {
          data: {
            node: {
              id: "shell-1",
              createdAt: "2026-01-01T00:00:00Z",
              closedAt: null,
              owner: { id: "u-1", name: "alice" },
              beacon: {
                id: "b-1",
                name: "beacon-web",
                principal: "root",
                agentIdentifier: "imix",
                interval: 30,
                transport: "TRANSPORT_HTTP1",
                host: {
                  id: "h-1",
                  name: "web-01",
                  primaryIP: "10.0.0.10",
                  externalIP: "",
                  platform: "PLATFORM_LINUX",
                  credentials: { edges: [] },
                  tags: { edges: [] },
                },
              },
              portals: [{ id: "101", closedAt: null }],
              pivots: { edges: [] },
            },
          },
        },
      },
      {
        request: {
          query: CREATE_NETWORK_HOST_MUTATION,
          variables: {
            input: {
              name: "bastion-ext",
              hostname: "bastion-ext",
              ipAddress: "10.9.9.9",
              subnet: "10.9.9.0/24",
              openPorts: [22],
            },
          },
        },
        result: {
          data: {
            createNetworkHost: {
              id: "created-99",
              name: "bastion-ext",
              hostname: "bastion-ext",
              ipAddress: "10.9.9.9",
              subnet: "10.9.9.0/24",
              openPorts: [22],
              host: null,
              networks: { edges: [] },
            },
          },
        },
      },
    ];

    try {
      localStorage.setItem("tavern_shell_nux_dismissed_v1", "true");
    } catch {
      // ignore
    }

    render(
      <ChakraProvider>
        <MockedProvider mocks={mocks} addTypename={false}>
          <AuthorizationContext.Provider
            value={{
              data: {
                me: {
                  id: "u-1",
                  name: "alice",
                  photoURL: "",
                  isActivated: true,
                  isAdmin: true,
                },
              },
              isLoading: false,
              error: undefined,
            }}
          >
            <MemoryRouter initialEntries={["/shells/shell-1"]}>
              <Routes>
                <Route path="/shells/:shellId" element={<Shell />} />
                <Route path="/shells" element={<Shell />} />
              </Routes>
            </MemoryRouter>
          </AuthorizationContext.Provider>
        </MockedProvider>
      </ChakraProvider>
    );

    await screen.findByTestId("mock-terminal-shell-1");
    const plusBtn = await screen.findByTestId("open-launcher-btn");
    fireEvent.click(plusBtn);

    const searchInput = await screen.findByLabelText("Search hosts or beacons");
    fireEvent.change(searchInput, {
      target: { value: "10.9.9.9" },
    });
    const createHostOption = screen.getByTestId("launcher-create-network-host");
    fireEvent.click(createHostOption);

    const modal = await screen.findByTestId("host-modal");
    expect(modal).toBeInTheDocument();
    expect(screen.getByText("New Host")).toBeInTheDocument();
    expect((screen.getByLabelText("IP Address") as HTMLInputElement).value).toBe("10.9.9.9");

    fireEvent.change(screen.getByLabelText("Name / Hostname"), {
      target: { value: "bastion-ext" },
    });
    fireEvent.change(screen.getByLabelText("Open Ports"), {
      target: { value: "22" },
    });
    fireEvent.click(screen.getByTestId("host-modal-submit"));

    await waitFor(() => {
      expect(screen.queryByTestId("host-modal")).not.toBeInTheDocument();
    });

    // Newly created NetworkHost appears immediately in + -> Pivot menu and prefills SSH modal
    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    fireEvent.click(screen.getByTestId("launcher-mode-pivot"));

    const pivotHostOption = await screen.findByTestId("launcher-pivot-host-nh-created-99");
    expect(pivotHostOption).toHaveTextContent("bastion-ext");
    fireEvent.click(pivotHostOption);

    const targetInput = await screen.findByPlaceholderText("user@host:22 or host:22");
    expect((targetInput as HTMLInputElement).value).toContain("10.9.9.9");
  });
});
