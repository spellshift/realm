import { useQuery, NetworkStatus } from "@apollo/client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BeaconOrderField, OrderDirection, TableRowLimit } from "../../../utils/enums";
import { Filters, useFilters } from "../../../context/FilterContext";
import { constructBeaconFilterQuery } from "../../../utils/constructQueryUtils";
import { Cursor } from "../../../utils/interfacesQuery";
import { GET_BEACON_IDS_QUERY } from "./queries";
import { BeaconIdsQueryTopLevel, GetBeaconIdsQueryVariables } from "./types";

export interface UseBeaconIdsOptions {
  applyFilters?: boolean;
  searchQuery?: string;
  pollInterval?: number;
}

export const useBeaconIds = (hostId?: string, options?: UseBeaconIdsOptions) => {
  const applyFilters = Boolean(options?.applyFilters);
  const searchQuery = options?.searchQuery?.trim() || "";
  const pollInterval = options?.pollInterval ?? 0;
  const { filters } = useFilters();

  const [allBeaconIds, setAllBeaconIds] = useState<string[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [endCursor, setEndCursor] = useState<Cursor | undefined>(undefined);

  const queryVariables = useMemo(
    () =>
      getBeaconIdsQuery(
        hostId,
        applyFilters ? filters : undefined,
        searchQuery,
        undefined
      ),
    [hostId, applyFilters, filters, searchQuery]
  );

  const { data, previousData, error, fetchMore, networkStatus, loading, refetch } = useQuery<BeaconIdsQueryTopLevel>(
    GET_BEACON_IDS_QUERY,
    {
      variables: queryVariables,
      pollInterval,
      notifyOnNetworkStatusChange: true,
      fetchPolicy: 'cache-and-network',
    }
  );

  // When data changes, update accumulated IDs
  useEffect(() => {
    const currentData = data ?? previousData;
    if (currentData?.beacons?.edges) {
      const ids = currentData.beacons.edges.map(edge => edge.node.id);
      setAllBeaconIds(ids);
      setHasMore(currentData.beacons.pageInfo?.hasNextPage ?? false);
      setEndCursor(currentData.beacons.pageInfo?.endCursor);
    }
  }, [data, previousData]);

  // Reset when query scope changes
  useEffect(() => {
    setAllBeaconIds([]);
    setHasMore(true);
    setEndCursor(undefined);
  }, [hostId, filters, searchQuery, applyFilters]);

  const loadMore = useCallback(async () => {
    if (!hasMore || loading) return;

    try {
      await fetchMore({
        variables: getBeaconIdsQuery(
          hostId,
          applyFilters ? filters : undefined,
          searchQuery,
          endCursor
        ),
        updateQuery: (previousResult, { fetchMoreResult }) => {
          if (!fetchMoreResult) return previousResult;

          const newEdges = fetchMoreResult.beacons.edges;
          const newIds = newEdges.map(edge => edge.node.id);

          // Append new IDs to existing list
          setAllBeaconIds(prev => [...prev, ...newIds]);
          setHasMore(fetchMoreResult.beacons.pageInfo?.hasNextPage ?? false);
          setEndCursor(fetchMoreResult.beacons.pageInfo?.endCursor);

          return {
            beacons: {
              ...fetchMoreResult.beacons,
              edges: [...(previousResult.beacons?.edges || []), ...newEdges],
            },
          };
        },
      });
    } catch (err) {
      console.error("Error loading more beacons:", err);
    }
  }, [hasMore, loading, fetchMore, hostId, applyFilters, filters, searchQuery, endCursor]);

  const currentData = data ?? previousData;

  return {
    data: currentData,
    beaconIds: allBeaconIds,
    initialLoading: networkStatus === NetworkStatus.loading && !currentData,
    error,
    hasMore,
    loadMore,
    refetch,
  };
};

const getBeaconIdsQuery = (
  hostId?: string,
  filters?: Filters,
  searchQuery?: string,
  afterCursor?: Cursor,
): GetBeaconIdsQueryVariables => {
  const defaultRowLimit = TableRowLimit.HostRowLimit;
  const whereClauses: Record<string, unknown>[] = [];

  if (hostId) {
    whereClauses.push({ hasHostWith: { id: hostId } });
  }

  if (filters && filters.beaconFields.length > 0) {
    const filterInfo = constructBeaconFilterQuery(filters.beaconFields, new Date());
    if (filterInfo?.hasBeaconWith) {
      whereClauses.push(filterInfo.hasBeaconWith);
    }
  }

  if (searchQuery) {
    whereClauses.push({
      or: [
        { nameContainsFold: searchQuery },
        { principalContainsFold: searchQuery },
        { hasHostWith: [{ nameContainsFold: searchQuery }] },
        { hasHostWith: [{ primaryIPContainsFold: searchQuery }] },
      ],
    });
  }

  const where =
    whereClauses.length === 0
      ? {}
      : whereClauses.length === 1
      ? whereClauses[0]
      : { and: whereClauses };

  const query: GetBeaconIdsQueryVariables = {
    where,
    first: defaultRowLimit,
    after: afterCursor || undefined,
    orderBy: [{ field: BeaconOrderField.LastSeenAt, direction: OrderDirection.Desc }],
  };

  return query;
};
