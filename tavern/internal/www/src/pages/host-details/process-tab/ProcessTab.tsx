import Button from "../../../components/tavern-base-ui/button/Button";
import { EmptyState, EmptyStateType } from "../../../components/tavern-base-ui/EmptyState";
import FreeTextSearch from "../../../components/tavern-base-ui/FreeTextSearch";
import { SortingControls } from "../../../context/SortContext";
import { ProcessesTable } from "./ProcessesTable";
import { useProcessIds } from "./useProcessIds";
import { CreateProcessQuestButton, RefetchProcessQuestButton } from "./process-quest-button";
import { useParams } from "react-router-dom";
import { PageNavItem } from "../../../utils/enums";

const ProcessTab = () => {
    const { hostId } = useParams();

    const {
        processIds,
        totalCount,
        initialLoading,
        error,
        searchTerm,
        setSearchTerm,
    } = useProcessIds(hostId || "");

        const renderTableContent = () => {
            if (error || !hostId) {
                return (
                    <EmptyState
                        type={EmptyStateType.error}
                        label="Error loading data"
                        details={error?.message || "Host ID not found"}
                    />
                );
            }
    
            if (initialLoading || totalCount === undefined) {
                return (
                    <EmptyState
                        type={EmptyStateType.loading}
                        label="Loading data..."
                    />
                );
            }
    
            if (totalCount === 0 && searchTerm.trim() !== "") {
                return (
                    <EmptyState
                        type={EmptyStateType.noMatches}
                        label="No data matching your filters"
                    >
                        <Button
                            onClick={() => setSearchTerm("")}
                            buttonVariant="solid"
                            buttonStyle={{ color: "purple", size: "md" }}
                        >
                            Clear filters
                        </Button>
                    </EmptyState>
                );
            }
    
            if (totalCount === 0 ) {
                return (
                    <EmptyState
                        type={EmptyStateType.noData}
                        label="No process list reported"
                    >
                        <CreateProcessQuestButton />
                    </EmptyState>
                );
            }
    
            return (
                <ProcessesTable
                    processIds={processIds}
                    hostId={hostId}
                />
            );
        };
    
        return (
            <div className="flex flex-col w-full gap-2 mt-2">
                <div className="flex flex-row justify-between items-center border-b border-gray-700 bg-gray-800 gap-2 py-2 sticky top-0 z-5 shadow-sm">
                    <div className='flex flex-row gap-2 items-center'>
                        <h3 className="text-xl font-semibold leading-6 text-gray-100">
                            Processes
                        </h3>
                        <p className='text-md text-gray-400'>{totalCount !== undefined && `(${totalCount})`}</p>
                    </div>
                    <div className="flex flex-row justify-end gap-2 w-full">
                        <RefetchProcessQuestButton />
                        <SortingControls sortType={PageNavItem.processes} />
                        <FreeTextSearch
                            labelVisible={false}
                            placeholder="Search by name or path"
                            defaultValue={searchTerm}
                            setSearch={setSearchTerm}
                        />
                    </div>
                </div>
    
                {renderTableContent()}
            </div>
        );
}

export default ProcessTab;
