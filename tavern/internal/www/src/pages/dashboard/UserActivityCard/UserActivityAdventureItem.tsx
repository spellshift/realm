import { FC } from "react";

interface UserActivityAdventureItemProps {
    adventureName: string;
}

// The grouping "circle" drawn around every quest that belongs to one
// adventure. Rendered behind the quest diamonds in the same row/lane.
export const UserActivityAdventureItem: FC<UserActivityAdventureItemProps> = ({ adventureName }) => (
    <>
        <div className="absolute inset-0 rounded-full border border-gray-500/70 bg-gray-700/25" />
        <span className="absolute bottom-full mb-1 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full bg-gray-700 text-gray-200 text-[10px] whitespace-nowrap">
            {adventureName}
        </span>
    </>
);
