import { FC } from "react";
import { Tab, TabGroup, TabList } from "@headlessui/react";
import { USER_ACTIVITY_RANGES, USER_ACTIVITY_RANGE_LABELS, useUserActivityChart } from "./useUserActivityChart";
import { UserActivityChart } from "./UserActivityChart";
import { UserActivityLegend } from "./UserActivityLegend";
import { MetricCard } from "../MetricCard";

export const UserActivityCard: FC = () => {
    const {
        range,
        selectedIndex,
        chartData,
        visibleBounds,
        questCount,
        userCount,
        loading,
        error,
        handleTabChange,
    } = useUserActivityChart();

    return (
        <div className="bg-gray-800 rounded-lg border border-gray-700 py-2 px-6 flex flex-col gap-4">
            <div className="flex flex-row justify-between items-center">
                <h3 className="text-lg font-semibold text-gray-100">User Activity</h3>

                <TabGroup selectedIndex={selectedIndex} onChange={handleTabChange}>
                    <TabList className="flex rounded-lg bg-gray-700 p-1">
                        {USER_ACTIVITY_RANGES.map((tabRange) => (
                            <Tab
                                key={tabRange}
                                className={({ selected }) =>
                                    `px-4 py-1.5 text-sm font-medium rounded-md transition-colors focus:outline-none focus:ring-2 focus:ring-purple-600 ${selected
                                        ? "bg-gray-900 text-purple-500 semi-bold shadow-sm"
                                        : "text-gray-300 hover:text-white hover:bg-gray-700"
                                    }`
                                }
                            >
                                {USER_ACTIVITY_RANGE_LABELS[tabRange]}
                            </Tab>
                        ))}
                    </TabList>
                </TabGroup>
            </div>

            <div className="flex flex-row gap-6 items-end">
                <MetricCard label="Quests" count={questCount} />
                <div className="text-xs text-gray-400 pb-1.5">across {userCount} user{userCount === 1 ? "" : "s"}</div>
            </div>

            <UserActivityChart loading={loading} error={error} chartData={chartData} range={range} visibleBounds={visibleBounds} />
            <UserActivityLegend rows={chartData.rows} />
        </div>
    );
};

export default UserActivityCard;
