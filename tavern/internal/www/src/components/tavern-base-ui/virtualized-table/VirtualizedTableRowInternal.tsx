import { useMemo } from "react";
import { useQuery } from "@apollo/client";
import { ChevronDown, ChevronRight } from "lucide-react";
import { VirtualizedTableRowInternalProps } from "./types";
import { renderCellSkeleton } from "./CellDefaultSkeleton";

export function VirtualizedTableRowInternal<TData, TResponse>({
    itemId,
    query,
    getVariables,
    extractData,
    columns,
    isVisible,
    pollInterval,
    onRowClick,
    onRowOpenInNewTab,
    minWidth,
    gridTemplateColumns,
    isExpanded,
    onToggleExpand,
    expandable,
}: VirtualizedTableRowInternalProps<TData, TResponse>) {
    const variables = useMemo(() => getVariables(itemId), [itemId, getVariables]);

    const { data } = useQuery<TResponse>(query, {
        variables,
        pollInterval: isVisible ? pollInterval : 0,
        fetchPolicy: 'cache-and-network',
    });

    const supportsExpand = expandable !== undefined;
    const fullGridTemplateColumns = supportsExpand ? `32px ${gridTemplateColumns}` : gridTemplateColumns;
    const rowClassName = "grid gap-2 px-4 py-4 bg-gray-900 border-t-2 border-gray-700 hover:bg-gray-700";

    if (!data) {
        return (
            <div
                className={rowClassName}
                style={{ gridTemplateColumns: fullGridTemplateColumns, minWidth }}
            >
                {supportsExpand && <div />}
                {columns.map((column) => (
                    <div key={column.key}>
                        {renderCellSkeleton(column)}
                    </div>
                ))}
            </div>
        );
    }

    const itemData = extractData(data, itemId);
    if (!itemData) {
        return null;
    }

    const canExpand = expandable?.isExpandable?.(itemData) ?? true;

    const handleExpandClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        onToggleExpand(itemId);
    };

    const handleClick = (e: React.MouseEvent) => {
        if (onRowOpenInNewTab && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            onRowOpenInNewTab(itemId);
            return;
        }
        onRowClick?.(itemId, itemData);
    };

    const handleAuxClick = (e: React.MouseEvent) => {
        if (onRowOpenInNewTab && e.button === 1) {
            e.preventDefault();
            onRowOpenInNewTab(itemId);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (onRowClick && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onRowClick(itemId, itemData);
        }
    };

    return (
        <div>
            <div
                className={`${rowClassName} ${onRowClick ? "cursor-pointer focus:outline-none focus:ring-1 focus:ring-inset focus:ring-purple-500" : ""}`}
                style={{ gridTemplateColumns: fullGridTemplateColumns, minWidth }}
                onClick={handleClick}
                onAuxClick={handleAuxClick}
                onKeyDown={handleKeyDown}
                tabIndex={onRowClick ? 0 : undefined}
                role={onRowClick ? "button" : undefined}
                aria-label={onRowClick ? `Select row` : undefined}
            >
                {supportsExpand && (
                    canExpand ? (
                        <button
                            type="button"
                            className="flex items-center justify-center cursor-pointer"
                            onClick={handleExpandClick}
                            aria-expanded={isExpanded}
                            aria-label={isExpanded ? "Collapse row" : "Expand row"}
                        >
                            {isExpanded ? (
                                <ChevronDown className="w-4 text-gray-300" />
                            ) : (
                                <ChevronRight className="w-4 text-gray-300" />
                            )}
                        </button>
                    ) : <div />
                )}
                {columns.map((column) => (
                    <div key={column.key} className="text-sm text-gray-200">
                        {column.render(itemData) ?? "-"}
                    </div>
                ))}
            </div>
            {isExpanded && canExpand && expandable && (
                <div className="bg-gray-900 border-b border-gray-700" style={{ minWidth }}>
                    {expandable.render(itemData)}
                </div>
            )}
        </div>
    );
}