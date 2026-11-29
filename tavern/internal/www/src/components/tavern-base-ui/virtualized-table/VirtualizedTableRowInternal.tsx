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
    minWidth,
    gridTemplateColumns,
    isExpanded,
    onToggleExpand,
    expandable,
    theme = "light",
}: VirtualizedTableRowInternalProps<TData, TResponse>) {
    const isDark = theme === "dark";
    const variables = useMemo(() => getVariables(itemId), [itemId, getVariables]);

    const { data } = useQuery<TResponse>(query, {
        variables,
        pollInterval: isVisible ? pollInterval : 0,
        fetchPolicy: 'cache-and-network',
    });

    const supportsExpand = expandable !== undefined;
    const fullGridTemplateColumns = supportsExpand ? `32px ${gridTemplateColumns}` : gridTemplateColumns;
    const rowClassName = isDark
        ? "grid gap-2 px-4 py-4 border-b border-gray-800/80 bg-[#151821] hover:bg-[#1b2130] transition-colors"
        : "grid gap-2 px-4 py-4 border-b border-gray-200 bg-white hover:bg-gray-50";

    if (!data) {
        return (
            <div
                className={rowClassName}
                style={{ gridTemplateColumns: fullGridTemplateColumns, minWidth }}
            >
                {supportsExpand && <div />}
                {columns.map((column) => (
                    <div key={column.key}>
                        {renderCellSkeleton(column, theme)}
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

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (onRowClick && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onRowClick(itemId, itemData);
        }
    };

    return (
        <div>
            <div
                className={`${rowClassName} ${onRowClick ? "cursor-pointer focus:outline-none focus:ring-2 focus:ring-inset focus:ring-purple-500" : ""}`}
                style={{ gridTemplateColumns: fullGridTemplateColumns, minWidth }}
                onClick={() => onRowClick?.(itemId, itemData)}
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
                                <ChevronDown className="w-4 text-gray-500" />
                            ) : (
                                <ChevronRight className="w-4 text-gray-500" />
                            )}
                        </button>
                    ) : <div />
                )}
                {columns.map((column) => (
                    <div key={column.key} className={`text-sm ${isDark ? "text-gray-200" : "text-gray-700"}`}>
                        {column.render(itemData) ?? "-"}
                    </div>
                ))}
            </div>
            {isExpanded && canExpand && expandable && (
                <div className={isDark ? "bg-[#12151d] border-b border-gray-800" : "bg-gray-50 border-b border-gray-200"} style={{ minWidth }}>
                    {expandable.render(itemData)}
                </div>
            )}
        </div>
    );
}
