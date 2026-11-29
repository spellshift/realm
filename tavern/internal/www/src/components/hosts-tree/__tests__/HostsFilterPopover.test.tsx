import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "@testing-library/jest-dom";
import { inferFilterFieldFromSearch } from "../../../pages/shell/utils/networkGraphUtils";
import {
    EMPTY_HOSTS_FILTERS,
    HostsFilterPopover,
    HostsFilterState,
} from "../HostsFilterPopover";

const StatefulHostsFilterHarness: React.FC<{
    initialFilters?: HostsFilterState;
}> = ({ initialFilters = EMPTY_HOSTS_FILTERS }) => {
    const [filters, setFilters] = useState<HostsFilterState>(initialFilters);
    return (
        <HostsFilterPopover
            filters={filters}
            onChange={setFilters}
            onClear={() => setFilters(EMPTY_HOSTS_FILTERS)}
        />
    );
};

describe("inferFilterFieldFromSearch", () => {
    it("classifies full IPs, partial IPs, CIDRs, IP:port targets, and IPv6 as ip", () => {
        expect(inferFilterFieldFromSearch("10.0.0.1")).toBe("ip");
        expect(inferFilterFieldFromSearch("10.0.0.")).toBe("ip");
        expect(inferFilterFieldFromSearch("192.168")).toBe("ip");
        expect(inferFilterFieldFromSearch("10.")).toBe("ip");
        expect(inferFilterFieldFromSearch("10.0.0.0/24")).toBe("ip");
        expect(inferFilterFieldFromSearch("10.0/16")).toBe("ip");
        expect(inferFilterFieldFromSearch("10.0.0.5:22")).toBe("ip");
        expect(inferFilterFieldFromSearch("ops@10.0.0.30:22")).toBe("ip");
        expect(inferFilterFieldFromSearch(":22")).toBe("ip");
        expect(inferFilterFieldFromSearch("fe80::1")).toBe("ip");
        expect(inferFilterFieldFromSearch("[fe80::1]:22")).toBe("ip");
        expect(inferFilterFieldFromSearch("fd00::/8")).toBe("ip");
    });

    it("classifies hostnames, FQDNs, invalid octets, and empty queries as name", () => {
        expect(inferFilterFieldFromSearch("web-01")).toBe("name");
        expect(inferFilterFieldFromSearch("db-01.corp.local")).toBe("name");
        expect(inferFilterFieldFromSearch("ops@fileserver:22")).toBe("name");
        expect(inferFilterFieldFromSearch("999.1.1.1")).toBe("name");
        expect(inferFilterFieldFromSearch("10.0.0.0/99")).toBe("name");
        expect(inferFilterFieldFromSearch("10.0.0.1.example.com")).toBe("name");
        expect(inferFilterFieldFromSearch("")).toBe("name");
    });
});

describe("HostsFilterPopover search prepopulation", () => {
    it("prepopulates the IP filter when the search bar holds an IP and Filters opens", () => {
        render(<StatefulHostsFilterHarness />);

        const searchInput = screen.getByTestId("hosts-tree-quick-search");
        fireEvent.change(searchInput, { target: { value: "10.0.0.20" } });

        fireEvent.click(screen.getByTestId("hosts-tree-filters-button"));

        expect(screen.getByTestId("hosts-tree-filter-ip")).toHaveValue("10.0.0.20");
        expect(screen.getByTestId("hosts-tree-filter-name")).toHaveValue("");
        expect(screen.getByTestId("hosts-tree-quick-search")).toHaveValue("");
        expect(screen.getByTestId("hosts-tree-filters-button")).toHaveTextContent("Filters (1)");
    });

    it("prepopulates the Name filter when the search bar holds a hostname and Filters opens", () => {
        render(<StatefulHostsFilterHarness />);

        const searchInput = screen.getByTestId("hosts-tree-quick-search");
        fireEvent.change(searchInput, { target: { value: "web-01.corp" } });

        fireEvent.click(screen.getByTestId("hosts-tree-filters-button"));

        expect(screen.getByTestId("hosts-tree-filter-name")).toHaveValue("web-01.corp");
        expect(screen.getByTestId("hosts-tree-filter-ip")).toHaveValue("");
        expect(screen.getByTestId("hosts-tree-quick-search")).toHaveValue("");
        expect(screen.getByTestId("hosts-tree-filters-button")).toHaveTextContent("Filters (1)");
    });

    it("preserves an existing populated target filter field without overwriting it", () => {
        render(
            <StatefulHostsFilterHarness
                initialFilters={{
                    ...EMPTY_HOSTS_FILTERS,
                    ip: "10.0.0.10",
                    quickSearch: "10.0.0.20",
                }}
            />
        );

        fireEvent.click(screen.getByTestId("hosts-tree-filters-button"));

        expect(screen.getByTestId("hosts-tree-filter-ip")).toHaveValue("10.0.0.10");
        expect(screen.getByTestId("hosts-tree-quick-search")).toHaveValue("10.0.0.20");
    });
});
