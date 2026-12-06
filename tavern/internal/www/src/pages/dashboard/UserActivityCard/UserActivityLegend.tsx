import { FC, useMemo } from "react";
import { getTacticColor } from "../../../utils/utils";
import { TomeTactic } from "../../../utils/enums";
import { UserActivityRow } from "./types";

interface UserActivityLegendProps {
    rows: UserActivityRow[];
}

// A legend of the tactics actually present in the current window, plus a note
// explaining the greyed-out "shared adventure" markers.
export const UserActivityLegend: FC<UserActivityLegendProps> = ({ rows }) => {
    const activeTactics = useMemo(() => {
        const tactics = new Set<string>();
        rows.forEach((row) => row.points.forEach((point) => {
            if (point.isOwnQuest) tactics.add(point.tactic);
        }));
        return Array.from(tactics);
    }, [rows]);

    const hasSharedQuests = useMemo(
        () => rows.some((row) => row.points.some((point) => !point.isOwnQuest)),
        [rows]
    );

    if (!activeTactics.length && !hasSharedQuests) return null;

    return (
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-2 mt-2">
            {activeTactics.map((tactic) => (
                <div key={tactic} className="flex items-center gap-1.5 text-xs">
                    <div
                        className="h-2.5 w-2.5 rotate-45 rounded-[2px]"
                        style={{ backgroundColor: getTacticColor(tactic) }}
                    />
                    <span className="text-gray-300">
                        {TomeTactic[tactic as keyof typeof TomeTactic] || tactic}
                    </span>
                </div>
            ))}
            {hasSharedQuests && (
                <div className="flex items-center gap-1.5 text-xs">
                    <div className="h-2.5 w-2.5 rotate-45 rounded-[2px] bg-gray-600 opacity-55" />
                    <span className="text-gray-300">Shared adventure (not created by this user)</span>
                </div>
            )}
        </div>
    );
};
