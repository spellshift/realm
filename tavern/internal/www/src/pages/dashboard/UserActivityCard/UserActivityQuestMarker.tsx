import { FC, FocusEventHandler, MouseEventHandler } from "react";
import { getTacticColor } from "../../../utils/utils";

interface UserActivityQuestMarkerProps {
    questName: string;
    tactic: string;
    isOwnQuest: boolean;
    onMouseEnter: MouseEventHandler<HTMLButtonElement>;
    onMouseLeave: MouseEventHandler<HTMLButtonElement>;
    onFocus: FocusEventHandler<HTMLButtonElement>;
    onBlur: FocusEventHandler<HTMLButtonElement>;
}

const GHOST_COLOR = "#4b5563"; // gray-600: quests in a shared adventure the row's user didn't create

// A single quest, drawn as a diamond and colored by tactic (or greyed out when
// it's someone else's quest inside a shared adventure). Positioned by the
// parent (the timeline library computes the item's slot; we just center
// ourselves inside it).
export const UserActivityQuestMarker: FC<UserActivityQuestMarkerProps> = ({
    questName,
    tactic,
    isOwnQuest,
    onMouseEnter,
    onMouseLeave,
    onFocus,
    onBlur,
}) => {
    const color = isOwnQuest ? getTacticColor(tactic) : GHOST_COLOR;

    return (
        <button
            type="button"
            aria-label={`Quest ${questName}`}
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 h-3 w-3 rotate-45 rounded-[2px] focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-500"
            style={{ backgroundColor: color, opacity: isOwnQuest ? 1 : 0.55, boxShadow: "0 0 0 1.5px rgba(255,255,255,0.35)" }}
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
            onFocus={onFocus}
            onBlur={onBlur}
        />
    );
};
