import React from 'react';
import { EmptyState, EmptyStateType } from '../EmptyState';
import { FilterControls, useFilters } from '../../../context/FilterContext';
import { SortingControls } from '../../../context/SortContext';
import Button from '../button/Button';
import { VirtualizedTableWrapperProps } from './types';

export const VirtualizedTableWrapper: React.FC<VirtualizedTableWrapperProps> = ({
    totalItems,
    loading,
    error,
    title = "Table",
    table,
    sortType,
    showFiltering = true,
    actions,
    emptyStateAction,
    theme = "light",
}) => {
    const { filterCount, resetFilters } = useFilters();
    const isDark = theme === "dark";

    const renderTableContent = () => {
        if (error) {
            return (
                <EmptyState
                    type={EmptyStateType.error}
                    label="Error loading data"
                    details={error.message}
                    theme={theme}
                />
            );
        }

        if (loading || totalItems === undefined) {
            return (
                <EmptyState
                    type={EmptyStateType.loading}
                    label="Loading data..."
                    theme={theme}
                />
            );
        }

        if (totalItems === 0 && filterCount > 0) {
            return (
                <EmptyState
                    type={EmptyStateType.noMatches}
                    label="No data matching your filters"
                    theme={theme}
                >
                    <Button
                        onClick={resetFilters}
                        buttonVariant="solid"
                        buttonStyle={{ color: "purple", size: "md" }}
                    >
                        Clear filters
                    </Button>
                </EmptyState>
            );
        }

        if (totalItems === 0) {
            return (
                <EmptyState
                    type={EmptyStateType.noData}
                    label="No data found"
                    theme={theme}
                >
                    {emptyStateAction}
                </EmptyState>
            );
        }

        return table;
    };

    return (
        <div className="flex flex-col w-full gap-2">
            <div
                className={
                    isDark
                        ? "flex flex-row justify-between items-center border-b border-gray-800 bg-transparent gap-2 py-2 sticky top-0 z-5"
                        : "flex flex-row justify-between items-center border-b border-gray-200 bg-white gap-2 py-2 sticky top-0 z-5 shadow-sm"
                }
            >
                <div className='flex flex-row gap-2 items-center'>
                    <h3 className={`text-xl font-semibold leading-6 ${isDark ? "text-gray-100" : "text-gray-900"}`}>
                        {title}
                    </h3>
                    <p className={`text-md ${isDark ? "text-gray-400" : "text-gray-600"}`}>{totalItems !== undefined && `(${totalItems})`}</p>
                </div>
                <div className="flex flex-row justify-end gap-2 w-full md:w-auto">
                    {actions}
                    {sortType && <SortingControls sortType={sortType} />}
                    {showFiltering && <FilterControls theme={theme} />}
                </div>
            </div>

            {renderTableContent()}
        </div>
    );
};

export default VirtualizedTableWrapper;
