import React, { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { VirtualizedTableWrapper } from "../../../components/tavern-base-ui/virtualized-table";
import { BeaconNode } from "../../../utils/interfacesQuery";
import { BeaconsTable } from "../../host-details/beacon-tab/BeaconsTable";
import { useBeaconIds } from "../../host-details/beacon-tab/useBeaconIds";

export interface ShellEmptyLandingProps {
  onSelectBeacon: (beacon: BeaconNode) => void;
}

const ShellEmptyLanding: React.FC<ShellEmptyLandingProps> = ({
  onSelectBeacon,
}) => {
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setSearchQuery("");
      return;
    }
    const timer = setTimeout(() => {
      setSearchQuery(trimmed);
    }, 150);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const {
    data,
    beaconIds,
    initialLoading,
    error,
    hasMore,
    loadMore,
  } = useBeaconIds(undefined, {
    applyFilters: true,
    searchQuery,
    pollInterval: 5000,
  });

  return (
    <div
      data-testid="shell-empty-landing"
      className="flex-1 overflow-y-auto bg-[#11131a] text-gray-200 px-6 py-8 md:px-10 md:py-10"
    >
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="max-w-2xl mx-auto">
          <div className="relative">
            <Search className="w-5 h-5 text-gray-500 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-testid="landing-beacon-search"
              aria-label="Search hosts or beacons"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search hosts, IPs, beacons, or principals..."
              className="w-full pl-12 pr-4 py-3.5 rounded-xl bg-[#171b24] border border-gray-800 text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:border-purple-500/70 transition-colors"
            />
          </div>
        </div>

        <VirtualizedTableWrapper
          theme="dark"
          title="Beacons"
          totalItems={data?.beacons?.totalCount}
          loading={initialLoading}
          error={error}
          showFiltering={true}
          table={
            <BeaconsTable
              beaconIds={beaconIds}
              hasMore={hasMore}
              onLoadMore={loadMore}
              theme="dark"
              showHost={true}
              showActions={false}
              height="calc(100vh - 250px)"
              onBeaconClick={onSelectBeacon}
            />
          }
        />
      </div>
    </div>
  );
};

export default ShellEmptyLanding;
