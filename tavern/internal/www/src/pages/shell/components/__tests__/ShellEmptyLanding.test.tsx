import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MockedProvider } from "@apollo/client/testing";
import { ChakraProvider } from "@chakra-ui/react";
import { MemoryRouter } from "react-router-dom";
import ShellEmptyLanding from "../ShellEmptyLanding";
import { FilterProvider } from "../../../../context/FilterContext";
import { GET_BEACON_DETAIL_QUERY, GET_BEACON_IDS_QUERY } from "../../../host-details/beacon-tab/queries";
import { BeaconOrderField, OrderDirection, TableRowLimit } from "../../../../utils/enums";
import { GET_BEACON_FILTER_OPTIONS } from "../../../../components/beacon-filter-bar/constants";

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

describe("ShellEmptyLanding", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("renders centered host search, dark Beacons table without actions column, Filters button, and launches shell on row click", async () => {
    const onSelectBeacon = vi.fn();

    const mocks = [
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
              totalCount: 1,
              pageInfo: {
                hasNextPage: false,
                hasPreviousPage: false,
                startCursor: null,
                endCursor: null,
              },
              edges: [{ node: { id: "b1" } }],
            },
          },
        },
      },
      {
        request: {
          query: GET_BEACON_DETAIL_QUERY,
          variables: { id: "b1" },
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
              edges: [
                {
                  node: {
                    id: "b1",
                    name: "beacon-root",
                    principal: "root",
                    interval: 60,
                    lastSeenAt: "2099-01-01T00:00:00Z",
                    transport: "TRANSPORT_GRPC",
                    host: {
                      id: "h1",
                      name: "web-01",
                      primaryIP: "10.1.0.5",
                      platform: "PLATFORM_LINUX",
                    },
                  },
                },
              ],
            },
          },
        },
      },
      {
        request: {
          query: GET_BEACON_IDS_QUERY,
          variables: {
            where: {
              or: [
                { nameContainsFold: "nomatch" },
                { principalContainsFold: "nomatch" },
                { hasHostWith: [{ nameContainsFold: "nomatch" }] },
                { hasHostWith: [{ primaryIPContainsFold: "nomatch" }] },
              ],
            },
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

    render(
      <ChakraProvider>
        <MockedProvider mocks={mocks} addTypename={false}>
          <MemoryRouter initialEntries={["/shells"]}>
            <FilterProvider>
              <ShellEmptyLanding onSelectBeacon={onSelectBeacon} />
            </FilterProvider>
          </MemoryRouter>
        </MockedProvider>
      </ChakraProvider>
    );

    expect(screen.getByTestId("shell-empty-landing")).toBeInTheDocument();
    expect(screen.getByTestId("landing-beacon-search")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Filters \(0\)/i })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("beacon-root")).toBeInTheDocument();
    });
    expect(screen.getByText("web-01")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New quest" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Create Shell")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("beacon-root"));
    expect(onSelectBeacon).toHaveBeenCalledWith(
      expect.objectContaining({ id: "b1", name: "beacon-root" })
    );

    fireEvent.change(screen.getByTestId("landing-beacon-search"), {
      target: { value: "nomatch" },
    });
    await waitFor(() => {
      expect(screen.getByText("No data found")).toBeInTheDocument();
    });
  });
});
