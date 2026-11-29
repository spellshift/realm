import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MockedProvider } from "@apollo/client/testing";
import { ChakraProvider } from "@chakra-ui/react";
import { GraphQLError } from "graphql";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import Shell from "../../index";
import {
  CLOSE_PIVOT_MUTATION,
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
import {
  GET_BEACON_DETAIL_QUERY,
  GET_BEACON_IDS_QUERY,
} from "../../../host-details/beacon-tab/queries";
import { GET_BEACON_FILTER_OPTIONS } from "../../../../components/beacon-filter-bar/constants";
import { BeaconOrderField, OrderDirection, TableRowLimit } from "../../../../utils/enums";
import { WORKSPACE_STORAGE_KEY } from "../../hooks/useShellWorkspace";
import { AuthorizationContext } from "../../../../context/AuthorizationContext";
import { PageWrapper } from "../../../../components/page-wrapper";
import { UserPreferencesContextProvider } from "../../../../context/UserPreferences";

vi.mock("@tanstack/react-virtual", async () => {
  const { useRef } = await import("react");
  return {
    useVirtualizer: ({ count }: { count: number }) => {
      const virtualizer = useRef<any>({});
      Object.assign(virtualizer.current, {
        getVirtualItems: () =>
          Array.from({ length: count }, (_, index) => ({
            index,
            start: index * 73,
            end: (index + 1) * 73,
          })),
        getTotalSize: () => count * 73,
        measureElement: () => undefined,
        range: { startIndex: 0, endIndex: Math.max(0, count - 1) },
      });
      return virtualizer.current;
    },
  };
});

const MOCK_EMPTY_ARR: any[] = [];
const MOCK_PROMPT_POS = { top: 0, left: 0, width: 0, height: 0, visible: false };
const MOCK_COMPLETION_POS = { x: 0, y: 0 };
const MOCK_TOOLTIP_STATE = { visible: false, x: 0, y: 0, signature: "", description: "" };
const MOCK_TERM_REF = { current: null };
const mockNoop = vi.fn();
const mockExecuteTrue = vi.fn(() => true);
const mockGetInputs = () => "";

vi.mock("../../hooks/useShellTerminal", () => ({
  useShellTerminal: (
    shellId: string,
    loading: boolean,
    error: any,
    shellData: any
  ) => ({
    termRef: MOCK_TERM_REF,
    connectionError:
      !loading &&
      error &&
      !/could not resolve to a node|node not found/i.test(error?.message || "") &&
      !shellData?.node?.id
        ? `Failed to load shell: ${error.message}`
        : null,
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
  const getShellMock = {
    request: { query: GET_SHELL, variables: { id: shellId } },
    result: {
      data: {
        node: {
          id: shellId,
          createdAt: "2026-01-01T00:00:00Z",
          closedAt: null,
          owner: { id: "u1", name: "op" },
          portals: [],
          pivots: { edges: [] },
          beacon: {
            id: beaconId,
            name: beaconName,
            principal: "root",
            agentIdentifier: "imix",
            transport: "TRANSPORT_GRPC",
            interval: 60,
            host: {
              id: hostId,
              name: hostName,
              primaryIP: "10.1.0.10",
              externalIP: null,
              platform: "PLATFORM_LINUX",
              credentials: { edges: [] },
              tags: { edges: [] },
            },
          },
        },
      },
    },
  };
  return [
    getShellMock,
    getShellMock,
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
    : [
        makeWorkspaceHostsMock(),
        makeWorkspaceHostsMock(),
        makeWorkspaceHostsMock(),
        {
          request: {
            query: GET_BEACON_IDS_QUERY,
            variables: {
              where: {},
              first: TableRowLimit.HostRowLimit,
              after: undefined,
              orderBy: [{ field: BeaconOrderField.LastSeenAt, direction: OrderDirection.Desc }],
            },
          },
          result: {
            data: {
              beacons: {
                totalCount: 0,
                pageInfo: {
                  hasNextPage: false,
                  hasPreviousPage: false,
                  startCursor: null,
                  endCursor: null,
                },
                edges: [],
              },
            },
          },
        },
        {
          request: {
            query: GET_BEACON_FILTER_OPTIONS,
            variables: {
              groupTag: { kind: "group" },
              serviceTag: { kind: "service" },
            },
          },
          result: {
            data: {
              groupTags: { edges: [] },
              serviceTags: { edges: [] },
              beacons: { edges: [] },
              hosts: { edges: [] },
            },
          },
        },
      ];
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
    sessionStorage.clear();
  });

  it("renders empty landing page at /shells, uses the main side navbar, and maintains collapsed state when switching pages", () => {
    const mocks = [
      makeWorkspaceHostsMock(),
      makeWorkspaceHostsMock(),
      makeWorkspaceHostsMock(),
      {
        request: {
          query: GET_BEACON_IDS_QUERY,
          variables: {
            where: {},
            first: TableRowLimit.HostRowLimit,
            after: undefined,
            orderBy: [{ field: BeaconOrderField.LastSeenAt, direction: OrderDirection.Desc }],
          },
        },
        result: {
          data: {
            beacons: {
              totalCount: 0,
              pageInfo: {
                hasNextPage: false,
                hasPreviousPage: false,
                startCursor: null,
                endCursor: null,
              },
              edges: [],
            },
          },
        },
      },
      {
        request: {
          query: GET_BEACON_FILTER_OPTIONS,
          variables: {
            groupTag: { kind: "group" },
            serviceTag: { kind: "service" },
          },
        },
        result: {
          data: {
            groupTags: { edges: [] },
            serviceTags: { edges: [] },
            beacons: { edges: [] },
            hosts: { edges: [] },
          },
        },
      },
      { request: { query: GET_SHELL_TOMES }, result: { data: { tomes: { edges: [] } } } },
    ];

    render(
      <ChakraProvider>
        <AuthorizationContext.Provider
          value={{
            data: { me: { id: "u1", name: "op", photoURL: "", isActivated: true, isAdmin: true } },
            isLoading: false,
            error: undefined,
          }}
        >
          <UserPreferencesContextProvider>
            <MockedProvider mocks={mocks} addTypename={false}>
              <MemoryRouter initialEntries={["/hosts"]}>
                <Routes>
                  <Route path="/" element={<PageWrapper />}>
                    <Route path="hosts" element={<div data-testid="hosts-page-view">Hosts Page</div>} />
                    <Route path="shells" element={<Shell />} />
                    <Route path="shells/:shellId" element={<Shell />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </MockedProvider>
          </UserPreferencesContextProvider>
        </AuthorizationContext.Provider>
      </ChakraProvider>
    );

    expect(screen.getByTestId("hosts-page-view")).toBeInTheDocument();
    expect(screen.queryByTestId("status-bar-sidebar-toggle")).not.toBeInTheDocument();

    // Minimize the main side navbar on /hosts before navigating to /shells
    fireEvent.click(screen.getByLabelText("Minimize"));
    expect(screen.getByLabelText("Expand")).toBeInTheDocument();

    // Switch to /shells via the main side navbar link -> remains minimized!
    fireEvent.click(screen.getByLabelText("Shells"));
    expect(screen.getByTestId("shell-empty-landing")).toBeInTheDocument();
    expect(screen.getByLabelText("Expand")).toBeInTheDocument();
    expect(screen.getByLabelText("Shells")).toHaveClass("bg-gray-800", "text-white");
    expect(screen.queryByTestId("shell-sidebar")).not.toBeInTheDocument();

    // Expand on /shells -> switch back to /hosts -> stays expanded!
    fireEvent.click(screen.getByLabelText("Expand"));
    expect(screen.getByLabelText("Minimize")).toBeInTheDocument();

    const hostsLinks = screen.getAllByRole("link", { name: "Hosts" });
    fireEvent.click(hostsLinks[0]);
    expect(screen.getByTestId("hosts-page-view")).toBeInTheDocument();
    expect(screen.getByLabelText("Minimize")).toBeInTheDocument();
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

  it("launches a new shell from /shells empty landing page by clicking anywhere on a BeaconsTable row", async () => {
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

    const beaconIdsMock = {
      request: {
        query: GET_BEACON_IDS_QUERY,
        variables: {
          where: {},
          first: TableRowLimit.HostRowLimit,
          after: undefined,
          orderBy: [{ field: BeaconOrderField.LastSeenAt, direction: OrderDirection.Desc }],
        },
      },
      result: {
        data: {
          beacons: {
            totalCount: 1,
            pageInfo: {
              hasNextPage: false,
              hasPreviousPage: false,
              startCursor: null,
              endCursor: null,
            },
            edges: [{ node: { id: "301" } }],
          },
        },
      },
    };

    const beaconDetailMock = {
      request: { query: GET_BEACON_DETAIL_QUERY, variables: { id: "301" } },
      result: {
        data: {
          beacons: {
            totalCount: 1,
            pageInfo: {
              hasNextPage: false,
              hasPreviousPage: false,
              startCursor: null,
              endCursor: null,
            },
            edges: [
              {
                node: {
                  id: "301",
                  name: "beacon-edge",
                  principal: "www-data",
                  interval: 60,
                  lastSeenAt: "2099-01-01T00:00:00Z",
                  transport: "TRANSPORT_HTTP1",
                  host: {
                    id: "30",
                    name: "edge-03",
                    primaryIP: "10.1.0.30",
                    platform: "PLATFORM_LINUX",
                  },
                },
              },
            ],
          },
        },
      },
    };

    const filterOptionsMock = {
      request: {
        query: GET_BEACON_FILTER_OPTIONS,
        variables: {
          groupTag: { kind: "group" },
          serviceTag: { kind: "service" },
        },
      },
      result: {
        data: {
          groupTags: { edges: [] },
          serviceTags: { edges: [] },
          beacons: { edges: [] },
          hosts: { edges: [] },
        },
      },
    };

    renderWorkspace(
      "/shells",
      [
        hostsWithoutExistingShellMock,
        hostsWithoutExistingShellMock,
        hostsWithoutExistingShellMock,
        beaconIdsMock,
        beaconDetailMock,
        filterOptionsMock,
        createShellMock,
        ...makeShellQueryMocks("88", "30", "edge-03", "301", "beacon-edge"),
      ],
      true
    );

    await waitFor(() => {
      expect(screen.getByText("beacon-edge")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("beacon-edge"));

    await waitFor(() => {
      expect(createShellCalled).toBe(true);
      expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells/88");
    });
  });

  it("closes displayed tab via cluster chip close button and removes host group when empty", async () => {
    const closeShell42Mock = {
      request: { query: CLOSE_SHELL_MUTATION, variables: { shellID: "42" } },
      result: { data: { closeShell: { id: "42", closedAt: "2026-01-01T01:00:00Z" } } },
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
            id: "shell-77",
            kind: "shell",
            hostId: "20",
            hostName: "db-02",
            beaconName: "beacon-db",
            shellId: "77",
          },
        ],
        activeTabId: "shell-42",
        hostOrder: ["10", "20"],
        hostFocusedTab: { "10": "shell-42", "20": "shell-77" },
      })
    );

    renderWorkspace("/shells/42", [closeShell42Mock]);

    expect(screen.getByTestId("host-cluster-toggle-10")).toBeInTheDocument();
    expect(screen.getByTestId("host-cluster-toggle-20")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("cluster-close-tab-shell-42"));

    await waitFor(() => {
      expect(screen.queryByTestId("host-cluster-toggle-10")).not.toBeInTheDocument();
      expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells/77");
    });
    expect(screen.getByTestId("host-cluster-toggle-20")).toBeInTheDocument();
  });

  it("closes stale tab automatically without alerting user when GET_SHELL fails with missing global node error", async () => {
    const missingId = "103079215111";
    const missingShellErrorMock = {
      request: { query: GET_SHELL, variables: { id: missingId } },
      result: {
        errors: [
          new GraphQLError(
            `Could not resolve to a node with the global id of '${missingId}'`
          ),
        ],
      },
    };
    const missingShellMocks = [
      missingShellErrorMock,
      missingShellErrorMock,
      {
        request: { query: GET_SHELL_HISTORY, variables: { id: missingId } },
        result: { data: { node: null } },
      },
      {
        request: { query: GET_SHELL_ACTIVE_USERS, variables: { id: missingId } },
        result: { data: { node: null } },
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

    renderWorkspace(`/shells/${missingId}`, missingShellMocks);

    await waitFor(() => {
      expect(screen.getByTestId("shell-empty-landing")).toBeInTheDocument();
    });
    expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells");
    expect(screen.queryByText(/Shell Connection Failed/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Could not resolve to a node/i)).not.toBeInTheDocument();
  });

  it("supports + menu segmented control to open new Eldritch shells, PTY sessions, and prefilled Pivot modal for NetworkHosts without active beacons", async () => {
    let spawnedNewShellOn101 = false;
    const createShellOn101Mock = {
      request: { query: CREATE_SHELL_MUTATION, variables: { beaconId: "101" } },
      result: () => {
        spawnedNewShellOn101 = true;
        return { data: { createShell: { id: "99" } } };
      },
    };

    const hostsWithNetworkTargetMock = {
      request: { query: GET_WORKSPACE_HOSTS },
      result: {
        data: {
          hosts: {
            totalCount: 1,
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
                                  portals: [{ id: "5", closedAt: null }],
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
          networkHosts: {
            totalCount: 1,
            edges: [
              {
                node: {
                  id: "55",
                  name: "vault-nh",
                  hostname: "vault-nh.internal",
                  ipAddress: "10.1.0.55",
                  subnet: "10.1.0.0/24",
                  openPorts: [2222, 8200],
                  host: null,
                  credentials: {
                    totalCount: 1,
                    edges: [
                      {
                        node: {
                          id: "cred-nh-55",
                          principal: "ops",
                          kind: "KIND_PASSWORD",
                          secret: "hunter2",
                          createdAt: "2026-01-01T00:00:00Z",
                        },
                      },
                    ],
                  },
                  networks: { edges: [] },
                },
              },
            ],
          },
          networks: { totalCount: 0, edges: [] },
        },
      },
    };

    renderWorkspace(
      "/shells/42",
      [
        hostsWithNetworkTargetMock,
        hostsWithNetworkTargetMock,
        hostsWithNetworkTargetMock,
        createShellOn101Mock,
        ...makeShellQueryMocks("99", "10", "web-01", "101", "beacon-web"),
      ],
      true
    );

    await waitFor(() => {
      expect(screen.getByTestId("host-cluster-toggle-10")).toBeInTheDocument();
    });

    // 1. Default Eldritch control opens a NEW shell on beacon-web even though shell 42 already exists
    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    expect(screen.getByTestId("launcher-mode-shell")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("launcher-item-101"));

    await waitFor(() => {
      expect(spawnedNewShellOn101).toBe(true);
      expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells/99");
    });

    // 2. PTY control opens a new PTY tab on beacon-web reusing its active portal
    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    fireEvent.click(screen.getByTestId("launcher-mode-pty"));
    fireEvent.click(screen.getByTestId("launcher-item-101"));

    await waitFor(() => {
      expect(screen.getByTestId("current-uri")).toHaveTextContent("/shells/42");
    });

    // 3. Pivot control shows ALL hosts (with active-session web-01 grouped at top) and opens prefilled Pivot modal for vault-nh
    fireEvent.click(screen.getByTestId("open-launcher-btn"));
    fireEvent.click(screen.getByTestId("launcher-mode-pivot"));
    const webPivotOption = screen.getByTestId("launcher-pivot-host-10");
    const vaultPivotOption = screen.getByTestId("launcher-pivot-host-nh-55");
    expect(webPivotOption).toBeInTheDocument();
    expect(
      webPivotOption.compareDocumentPosition(vaultPivotOption) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(vaultPivotOption);

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Pivot" })).toBeInTheDocument();
    });
    expect((screen.getByLabelText("Target") as HTMLInputElement).value).toBe("ops@10.1.0.55:2222");
    expect(screen.getByTestId("ssh-host-option-nh-55")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("ssh-cred-option-cred-nh-55")).toHaveAttribute("aria-pressed", "true");
  });

  it("closes unbound synthetic pivot attempts from Access drawer without calling closePivot mutation", async () => {
    const syntheticPivotTabId = "pivot-42-1795990555078-3";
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
            id: syntheticPivotTabId,
            kind: "pivot",
            hostId: "10",
            hostName: "web-01",
            beaconName: "beacon-web",
            shellId: "42",
            target: "ubuntu@10.1.0.55:22",
          },
        ],
        activeTabId: syntheticPivotTabId,
        hostOrder: ["10"],
        hostFocusedTab: { "10": syntheticPivotTabId },
      })
    );

    let closePivotCalled = false;
    const closePivotSpyMock = {
      request: {
        query: CLOSE_PIVOT_MUTATION,
        variables: { pivotID: syntheticPivotTabId },
      },
      result: () => {
        closePivotCalled = true;
        return { data: { closePivot: { id: syntheticPivotTabId } } };
      },
    };

    renderWorkspace("/shells/42", [closePivotSpyMock]);

    await waitFor(() => {
      expect(screen.getByTestId("cluster-tab-shell-42")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText("Toggle access"));

    const pendingPivotRows = await screen.findAllByTestId(`hosts-tree-pivot-${syntheticPivotTabId}`);
    expect(pendingPivotRows.length).toBeGreaterThan(0);

    const closePivotBtns = screen.getAllByLabelText("Close pivot ubuntu@10.1.0.55:22");
    fireEvent.click(closePivotBtns[0]);

    await waitFor(() => {
      expect(screen.queryByTestId(`hosts-tree-pivot-${syntheticPivotTabId}`)).not.toBeInTheDocument();
    });

    const persisted = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY) || "{}");
    expect((persisted.tabs || []).some((t: any) => t.id === syntheticPivotTabId)).toBe(false);
    expect(closePivotCalled).toBe(false);
    expect(screen.queryByText(/Failed to close session/i)).not.toBeInTheDocument();
  });
});
