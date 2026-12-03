import { Tab, TabList } from "@headlessui/react";
import { Hammer, Settings2, Users } from "lucide-react";

const tabClass = ({ selected }: { selected: boolean }) =>
    `p-4 flex flex-row gap-1 items-center border-t-2 border-l-2 border-r-2 border-gray-800 rounded-t-lg focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-gray-800 ${
        selected
            ? "border-t-purple-600 border-l-transparent border-r-transparent bg-gray-900 text-purple-600 hover:bg-gray-800"
            : "border-t-gray-600 hover:bg-gray-700 hover:border-t-purple-600"
    }`;

export interface AdminTabsProps {
    userCount?: number;
    profileCount?: number;
    builderCount?: number;
}

export const AdminTabs = ({
    userCount,
    profileCount,
    builderCount,
}: AdminTabsProps) => (
    <TabList className="flex flex-row w-full text-gray-200">
        <Tab className={tabClass}>
            <Users className="w-4 h-4" />
            <div>Users</div>
            {userCount !== undefined && <div>({userCount})</div>}
        </Tab>
        <Tab className={tabClass}>
            <Settings2 className="w-4 h-4" />
            <div>Profiles</div>
            {profileCount !== undefined && <div>({profileCount})</div>}
        </Tab>
        <Tab className={tabClass}>
            <Hammer className="w-4 h-4" />
            <div>Builders</div>
            {builderCount !== undefined && <div>({builderCount})</div>}
        </Tab>
    </TabList>
);

export default AdminTabs;
