import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MockedProvider } from "@apollo/client/testing";
import { ChakraProvider } from "@chakra-ui/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import Shell from "../../index";
import {
  CLOSE_SHELL_MUTATION,
  CREATE_SHELL_MUTATION,
  GET_BEACON_STATUS,
  GET_OPERATOR_NOTES,
  GET_PORTAL_STATUS,
  GET_SHELL,
  GET_SHELL_ACTIVE_USERS,
  GET_SHELL_CROSS_SESSION_HISTORY,
  GET_SHELL_HISTORY,
  GET_SHELL_KNOWLEDGE_GRAPH,
  GET_SHELL_TOMES,
  GET_WORKSPACE_HOSTS,
} from "../../graphql";
import { WORKSPACE_STORAGE_KEY } from "../../hooks/useShellWorkspace";
import { AuthorizationContext } from "../../../../context/AuthorizationContext";

const MOCK_EMPTY_ARR: any[] = [];
const MOCK_PROMPT_POS = { top: 0, left: 0, width: 0, height: 0, visible: false };
const MOCK_COMPLETION_POS = { x: 0, y: 0 };
const MOCK_TOOLTIP_STATE = { visible: false, x: 0, y: 0, signature: "", description: "" };
const MOCK_TERM_REF = { current: null };
const mockNoop = vi.fn();
const mockExecuteTrue = vi.fn(() => true);
const mockGetInputs = () => "";

vi.mock("../../hooks/useShellTerminal", () => ({
  useShellTerminal: () => ({
    termRef: MOCK_TERM_REF,
    connectionError: null,
    completions: MOCK_EMPTY_ARR,
    showCompletions: false,
    completionPos: MOCK_COMPLETION_POS,
    completionIndex: 0,
    promptPos: MOCK_PROMPT_POS,
    isAwaitingCommand: false,
    completedTaskIds: MOCK_EMPTY_ARR,
    handleMouseMove: mockNoop,
    tooltipState: MOCK_TOOLTIP_STATE,
    handleCompletionSelect: mockNoop,
    connectionStatus: "connected",
    connectionMessage: undefined,
    isReplReady: true,
    isInitialConnecting: false,
    handleTooltipMouseEnter: mockNoop,
    handleTooltipMouseLeave: mockNoop,
    getSessionInputs: mockGetInputs,
    setShellInput: mockNoop,
    executeCode: mockExecuteTrue,
    clearTerminal: mockNoop,
    localHistory: MOCK_EMPTY_ARR,
    focusTerminal: mockNoop,
    sendCtrlC: mockNoop,
    sendCtrlR: mockNoop,
    reconnect: mockNoop,
  }),
}));

vi.mock("../../hooks/useStreamingTerminal", () => ({
  useStreamingTerminal: () => ({
    termRef: MOCK_TERM_REF,
  }),
}));

const LocationObserver: React.FC<{ onChange: (uri: string) => void }> = ({ onChange }) => {
  const loc = useLocation();
  onChange(`${loc.pathname}${loc.search}`);
  return <div data-testid="current-uri">{`${loc.pathname}${loc.search}`}</div>;
};

const NavigateButton: React.FC<{ to: string; label: string }> = ({ to, label }) => {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)}>
      {label}
    </button>
  );
};

function makeWorkspaceHostsMock() {
  return {
    request: { query: GET_WORKSPACE_HOSTS },
    result: {
      data: {
        hosts: {
          totalCount: 2,
          edges: [
            {
              node: {
                id: "10",
                name: "web-01",
                primaryIP: "10.1.0.10",
                externalIP: null,
                platform: "PLATFORM_LINUX",
                lastSeenAt: "2099-01-01T00:00:00Z",
                tags: { edges: [] },
                beacons: {
                  totalCount: 1,
                  edges: [
                    {
                      node: {
                        id: "101",
                        name: "beacon-web",
                        principal: "root",
                        transport: "TRANSPORT_GRPC",
                        lastSeenAt: "2099-01-01T00:00:00Z",
                        nextSeenAt: "2099-01-01T00:01:00Z",
                        interval: 60,
                        shells: {
                          edges: [
                            {
                              node: {
                                id: "42",
                                createdAt: "2026-01-01T00:00:00Z",
                                closedAt: null,
                                portals: [],
                                owner: { id: "u1", name: "op" },
                                activeUsers: { edges: [] },
                                pivots: {
                                  edges: [
                                    {
                                      node: {
                                        id: "99",
                                        createdAt: "2026-01-01T00:05:00Z",
                                        kind: "ssh",
                                        destination: "admin@10.2.0.5:22",
                                        port: 22,
                                        closedAt: null,
                                        data: "",
                                      },
                                    },
                                  ],
                                },
                                shellTasks: { edges: [] },
                              },
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
                credentials: { totalCount: 0, edges: [] },
                files: { totalCount: 0, edges: [] },
              },
            },
            {
              node: {
                id: "20",
                name: "db-02",
                primaryIP: "10.1.0.20",
                externalIP: null,
                platform: "PLATFORM_WINDOWS",
                lastSeenAt: "2099-01-01T00:00:00Z",
                tags: { edges: [] },
                beacons: {
                  totalCount: 1,
                  edges: [
                    {
                      node: {
                        id: "201",
                        name: "beacon-db",
                        principal: "SYSTEM",
                        transport: "TRANSPORT_HTTP1",
                        lastSeenAt: "2099-01-01T00:00:00Z",
                        nextSeenAt: "2099-01-01T00:01:00Z",
                        interval: 60,
                        shells: {
                          edges: [
                            {
                              node: {
                                id: "77",
                                createdAt: "2026-01-01T00:10:00Z",
                                closedAt: null,
                                portals: [],
                                owner: { id: "u1", name: "op" },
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
                credentials: { totalCount: 0, edges: [] },
                files: { totalCount: 0, edges: [] },
              },
            },
          ],
        },
        networkHosts: { totalCount: 0, edges: [] },
        networks: { totalCount: 0, edges: [] },
      },
    },
  };
}

function makeShellQueryMocks(shellId: string, hostId: string, hostName: string, beaconId: string, beaconName: string) {
  return [
    {
      request: { query: GET_SHELL, variables: { id: shellId } },
      result: {
        data: {
          node: {
            id: shellId,
            createdAt: "2026-01-01T00:00:00Z",
            closedAt: null,
            owner: { id: "u1", name: "op", photoURL: "" },
            portals: [],
            pivots: [],
            beacon: {
              id: beaconId,
              name: beaconName,
              principal: "root",
              host: {
                id: hostId,
                name: hostName,
                primaryIP: "10.1.0.10",
                externalIP: null,
                platform: "PLATFORM_LINUX",
                tags: { edges: [] },
              },
              agent: { id: "a1", identifier: "imix" },
              transport: "TRANSPORT_GRPC",
              interval: 60,
              lastSeenAt: "2099-01-01T00:00:00Z",
              nextSeenAt: "2099-01-01T00:01:00Z",
            },
          },
        },
      },
    },
    {
      request: { query: GET_BEACON_STATUS, variables: { id: beaconId } },
      result: {
        data: {
          node: {
            id: beaconId,
            lastSeenAt: "2099-01-01T00:00:00Z",
            nextSeenAt: "2099-01-01T00:01:00Z",
            interval: 60,
          },
        },
      },
    },
    {
      request: { query: GET_PORTAL_STATUS, variables: { id: shellId } },
      result: { data: { node: { id: shellId, closedAt: null, portals: [] } } },
    },
    {
      request: { query: GET_SHELL_HISTORY, variables: { id: shellId } },
      result: { data: { node: { id: shellId, shellTasks: { edges: [] } } } },
    },
    {
      request: { query: GET_SHELL_ACTIVE_USERS, variables: { id: shellId } },
      result: { data: { node: { id: shellId, activeUsers: { edges: [] } } } },
    },
    {
      request: {
        query: GET_SHELL_KNOWLEDGE_GRAPH,
        variables: { hostId },
      },
      result: {
        data: {
          currentHost: {
            id: hostId,
            name: hostName,
            primaryIP: "10.1.0.10",
            externalIP: null,
            platform: "PLATFORM_LINUX",
            lastSeenAt: "2099-01-01T00:00:00Z",
            beacons: { edges: [] },
            files: { totalCount: 0, edges: [] },
            processes: { totalCount: 0 },
            tags: { edges: [] },
            credentials: { totalCount: 0, edges: [] },
          },
          hosts: { edges: [] },
          networkHosts: { totalCount: 0, edges: [] },
          networks: { totalCount: 0, edges: [] },
        },
      },
    },
    {
      request: { query: GET_SHELL_CROSS_SESSION_HISTORY },
      result: { data: { crossSessionShells: { edges: [] } } },
    },
    {
      request: { query: GET_OPERATOR_NOTES },
      result: { data: { operatorNotes: { edges: [] } } },
    },
  ];
}

function renderWorkspace(
  initialEntry: string,
  extraMocks: any[] = [],
  skipDefaultWorkspaceMocks = false
) {
  let latestUri = initialEntry;
  const defaultWorkspaceMocks = skipDefaultWorkspaceMocks
    ? []
    : [makeWorkspaceHostsMock(), makeWorkspaceHostsMock(), makeWorkspaceHostsMock()];
  const mocks = [
    ...defaultWorkspaceMocks,
    { request: { query: GET_SHELL_TOMES }, result: { data: { tomes: { edges: [] } } } },
    { request: { query: GET_SHELL_TOMES }, result: { data: { tomes: { edges: [] } } } },
    { request: { query: GET_OPERATOR_NOTES }, result: { data: { operatorNotes: { edges: [] } } } },
    ...makeShellQueryMocks("42", "10", "web-01", "101", "beacon-web"),
    ...makeShellQueryMocks("77", "20", "db-02", "201", "beacon-db"),
    ...extraMocks,
  ];

  const authValue: any = {
    data: { me: { id: "u1", name: "op", isActivated: true, isAdmin: true } },
    isLoading: false,
    error: undefined,
  };

  render(
    <ChakraProvider>
      <AuthorizationContext.Provider value={authValue}>
        <MockedProvider mocks={mocks} addTypename={false}>
          <MemoryRouter initialEntries={[initialEntry]}>
            <LocationObserver onChange={(uri) => (latestUri = uri)} />
            <NavigateButton to="/shells/77" label="Open Link Shell 77" />
            <Routes>
              <Route path="/shells" element={<Shell />} />
              <Route path="/shells/:shellId" element={<Shell />} />
            </Routes>
          </MemoryRouter>
        </MockedProvider>
      </AuthorizationContext.Provider>
    </ChakraProvider>
  );

  return () => latestUri;
}

describe("ShellWorkspacePage integration", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("renders empty landing page at /shells and includes Shells link in ShellSidebar", () => {
    renderWorkspace("/shells");

    expect(screen.getByTestId("shell-empty-landing")).toBeInTheDocument();
    expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells");

    // Expand sidebar and check Shells nav link exists
    fireEvent.click(screen.getByTestId("status-bar-sidebar-toggle"));
    expect(screen.getByRole("link", { name: "Shells" })).toHaveAttribute("href", "/shells");
  });

  it("restores previously opened workspace shells on /shells and focuses the last active shell", async () => {
    localStorage.setItem(
      WORKSPACE_STORAGE_KEY,
      JSON.stringify({
        tabs: [
          {
            id: "shell-42",
            kind: "shell",
            hostId: "10",
            hostName: "web-01",
            beaconName: "beacon-web",
            shellId: "42",
          },
          {
            id: "shell-77",
            kind: "shell",
            hostId: "20",
            hostName: "db-02",
            beaconName: "beacon-db",
            shellId: "77",
          },
        ],
        activeTabId: "shell-77",
        hostOrder: ["10", "20"],
        hostFocusedTab: { "10": "shell-42", "20": "shell-77" },
      })
    );

    renderWorkspace("/shells");

    await waitFor(() => {
      expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells/77");
    });
    expect(screen.getByTestId("cluster-tab-shell-42")).toBeInTheDocument();
    expect(screen.getByTestId("cluster-tab-shell-77")).toBeInTheDocument();
  });

  it("merges linked shells into existing workspace without clearing tabs, updates URI on switch, and keeps pivots open when closing shell", async () => {
    let closeShellCalled = false;
    const closeShellMock = {
      request: { query: CLOSE_SHELL_MUTATION, variables: { shellID: "42" } },
      result: () => {
        closeShellCalled = true;
        return { data: { closeShell: { id: "42", closedAt: "2026-01-01T01:00:00Z" } } };
      },
    };

    localStorage.setItem(
      WORKSPACE_STORAGE_KEY,
      JSON.stringify({
        tabs: [
          {
            id: "shell-42",
            kind: "shell",
            hostId: "10",
            hostName: "web-01",
            beaconName: "beacon-web",
            shellId: "42",
          },
          {
            id: "pivot-99",
            kind: "pivot",
            hostId: "10",
            hostName: "web-01",
            beaconName: "beacon-web",
            shellId: "42",
            pivotId: "99",
            target: "admin@10.2.0.5:22",
          },
        ],
        activeTabId: "shell-42",
        hostOrder: ["10"],
        hostFocusedTab: { "10": "shell-42" },
      })
    );

    renderWorkspace("/shells/42", [closeShellMock]);

    expect(screen.getByTestId("shell-instance-shell-42")).toBeInTheDocument();
    expect(screen.getByTestId("pivot-instance-pivot-99")).toHaveClass("hidden");

    // Navigate via external link to /shells/77 -> adds db-02 without clearing web-01 or pivot-99!
    fireEvent.click(screen.getByText("Open Link Shell 77"));
    await waitFor(() => {
      expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells/77");
    });

    await waitFor(() => {
      expect(screen.getByTestId("host-cluster-toggle-10")).toBeInTheDocument();
      expect(screen.getByTestId("host-cluster-toggle-20")).toBeInTheDocument();
    });
    // Background shell-42 stays mounted cleanly via CSS hidden
    expect(screen.getByTestId("shell-instance-shell-42")).toHaveClass("hidden");

    // Quick switch back to web-01 tab -> updates URI to /shells/42
    fireEvent.click(screen.getByTestId("cluster-tab-shell-42"));
    await waitFor(() => {
      expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells/42");
    });

    // Open switcher for host 10 and close shell-42 via × -> terminates shell-42, keeps pivot-99!
    fireEvent.click(screen.getByTestId("host-cluster-toggle-10"));
    fireEvent.click(screen.getByTestId("switcher-close-tab-shell-42"));

    await waitFor(() => {
      expect(closeShellCalled).toBe(true);
    });
    expect(screen.queryByTestId("cluster-tab-shell-42")).not.toBeInTheDocument();
    expect(screen.getByTestId("cluster-tab-pivot-99")).toBeInTheDocument();
    expect(screen.getByTestId("pivot-instance-pivot-99")).toBeInTheDocument();
  });

  it("launches a new shell from /shells empty landing page via CreateShell", async () => {
    let createShellCalled = false;
    const createShellMock = {
      request: { query: CREATE_SHELL_MUTATION, variables: { beaconId: "301" } },
      result: () => {
        createShellCalled = true;
        return { data: { createShell: { id: "88" } } };
      },
    };
    const hostsWithoutExistingShellMock = {
      request: { query: GET_WORKSPACE_HOSTS },
      result: {
        data: {
          hosts: {
            totalCount: 1,
            edges: [
              {
                node: {
                  id: "30",
                  name: "edge-03",
                  primaryIP: "10.1.0.30",
                  externalIP: null,
                  platform: "PLATFORM_LINUX",
                  lastSeenAt: "2099-01-01T00:00:00Z",
                  tags: { edges: [] },
                  beacons: {
                    totalCount: 1,
                    edges: [
                      {
                        node: {
                          id: "301",
                          name: "beacon-edge",
                          principal: "www-data",
                          transport: "TRANSPORT_HTTP1",
                          lastSeenAt: "2099-01-01T00:00:00Z",
                          nextSeenAt: "2099-01-01T00:01:00Z",
                          interval: 60,
                          shells: { edges: [] },
                        },
                      },
                    ],
                  },
                  credentials: { totalCount: 0, edges: [] },
                  files: { totalCount: 0, edges: [] },
                },
              },
            ],
          },
          networkHosts: { totalCount: 0, edges: [] },
          networks: { totalCount: 0, edges: [] },
        },
      },
    };

    renderWorkspace(
      "/shells",
      [
        hostsWithoutExistingShellMock,
        hostsWithoutExistingShellMock,
        hostsWithoutExistingShellMock,
        createShellMock,
        ...makeShellQueryMocks("88", "30", "edge-03", "301", "beacon-edge"),
      ],
      true
    );

    await waitFor(() => {
      expect(screen.getByTestId("landing-beacon-301")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("landing-beacon-301"));

    await waitFor(() => {
      expect(createShellCalled).toBe(true);
      expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells/88");
    });
  });
});
