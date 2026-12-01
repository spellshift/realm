import { Tab, TabList } from "@headlessui/react"
import { useHost } from "../../../context/HostContext";
import { ArrowUpDownIcon, FileCheckIcon, KeyRoundIcon, ListVideo, TerminalIcon, Shell, Images } from "lucide-react";

const tabClass = ({ selected }: { selected: boolean }) =>
    `p-4 flex flex-row gap-1 items-center border-t-2 border-l-2 border-r-2 rounded-t-lg focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-gray-800 ${
        selected
            ? "border-t-purple-600 border-l-transparent border-r-transparent bg-gray-900 text-purple-600 hover:bg-gray-800"
            : "border-transparent hover:bg-gray-700 hover:border-t-purple-600"
    }`;

const HostTabs = () => {
    const { data: host, taskCount, totalShellCount, activeShellCount, totalPortalCount, activePortalCount } = useHost();

    return (
        <TabList className="flex flex-row border-gray-700 w-full bg-gray-800 text-gray-200">
            <Tab className={tabClass}>
                <ArrowUpDownIcon className="w-4 h-4" />
                <div>
                    Beacons
                </div>
                <div>
                    {host?.beacons?.totalCount !== undefined && `(${host.beacons.totalCount})`}
                </div>
            </Tab>
            <Tab className={tabClass}>
                <FileCheckIcon className="w-4 h-4" />
                <div>
                    Tasks
                </div>
                <div>
                    {taskCount !== undefined && `(${taskCount})`}
                </div>
            </Tab>
            <Tab className={tabClass}>
                <ListVideo className="w-4 h-4" />
                <div>
                    Processes 
                </div>
                <div>
                    {host?.processes?.totalCount !== undefined && `(${host.processes.totalCount})`}
                </div>
            </Tab>
            <Tab className={tabClass}>
                <KeyRoundIcon className="w-4 h-4" />
                <div>
                    Files
                </div>
                <div>
                    {host?.files?.totalCount !== undefined && `(${host.files.totalCount})`}
                </div>
            </Tab>
            <Tab className={tabClass}>
                <KeyRoundIcon className="w-4 h-4" />
                <div>
                    Credentials
                </div>
                <div>
                    {host?.credentials?.totalCount !== undefined && `(${host.credentials.totalCount})`}
                </div>
            </Tab>
            <Tab className={tabClass}>
                <TerminalIcon className="w-4 h-4" />
                <div>
                    Shells
                </div>
                <div>
                    {totalShellCount !== undefined && `(${activeShellCount ?? 0}/${totalShellCount})`}
                </div>
            </Tab>
            <Tab className={tabClass}>
                <Shell className="w-4 h-4" />
                <div>
                    Portals
                </div>
                <div>
                    {totalPortalCount !== undefined && `(${activePortalCount ?? 0}/${totalPortalCount})`}
                </div>
            </Tab>
            <Tab className={tabClass}>
                <Images className="w-4 h-4" />
                <div>
                    Screenshots
                </div>
                <div>
                    {host?.screenshots?.totalCount !== undefined && `(${host.screenshots.totalCount})`}
                </div>
            </Tab>
        </TabList>
    )
}
export default HostTabs;
