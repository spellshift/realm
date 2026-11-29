import React, { FC } from "react";
import { Ring } from '@uiball/loaders'
import { AdjustmentsHorizontalIcon, ExclamationTriangleIcon, NoSymbolIcon } from "@heroicons/react/24/outline";

export enum EmptyStateType {
    error = "Error",
    noData = "No Data",
    noMatches = "No Matches",
    loading = "Loading",
    noIcon = "No Icon"
}

type EmptyStateProps = {
    label: string,
    type: EmptyStateType,
    details?: string,
    theme?: "light" | "dark",
    children?: React.ReactNode
}
export const EmptyState: FC<EmptyStateProps> = (props) => {
    const {
        label,
        details,
        type = EmptyStateType.noData,
        theme = "light",
        children
    } = props;
    const isDark = theme === "dark";

    function getEmptyStateIcon(type: EmptyStateType) {
        switch (type) {
            case EmptyStateType.error:
                return <ExclamationTriangleIcon width={24} className={isDark ? "text-gray-400" : undefined} />
            case EmptyStateType.noMatches:
                return <AdjustmentsHorizontalIcon width={24} className={isDark ? "text-gray-400" : undefined} />
            case EmptyStateType.loading:
                return (<Ring
                    size={24}
                    lineWeight={2}
                    speed={2}
                    color={isDark ? "#9ca3af" : "black"}
                />);
            case EmptyStateType.noData:
                return <NoSymbolIcon width={24} className={isDark ? "text-gray-400" : undefined} />
            case EmptyStateType.noIcon:
            default:
                return null;
        }
    }

    return (
        <div className="flex flex-col w-full h-full items-center justify-center p-8 gap-2">
            {getEmptyStateIcon(type)}
            <h2 className={`text-base font-semibold leading-6 max-w-lg text-center ${isDark ? "text-gray-200" : "text-gray-900"}`}>{label}</h2>
            {details && <p className={`text-sm max-w-lg text-center ${isDark ? "text-gray-400" : "text-gray-700"}`}>{details}</p>}
            {children && (<div className="py-2">{children}</div>)}
        </div>
    )
}
