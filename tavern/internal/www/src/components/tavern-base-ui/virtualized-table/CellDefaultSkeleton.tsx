import { VirtualizedTableColumn } from "./types";

/**
 * Default skeleton component for loading states
 * Renders an animated pulse bar that fills the available width
 */
export const CellDefaultSkeleton = ({ theme = "light" }: { theme?: "light" | "dark" }) => (
    <div className="flex items-center min-w-0">
        <div className={`h-4 rounded animate-pulse w-3/4 ${theme === "dark" ? "bg-gray-800" : "bg-gray-200"}`}></div>
    </div>
);

/**
 * Renders the skeleton for a column, falling back to default if not provided
 */
export const renderCellSkeleton = <TData,>(column: VirtualizedTableColumn<TData>, theme: "light" | "dark" = "light") => {
    return column.renderSkeleton ? column.renderSkeleton() : <CellDefaultSkeleton theme={theme} />;
};
