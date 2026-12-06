import { FC } from "react";
import moment from "moment";
import { getTacticColor } from "../../../utils/utils";
import { TomeTactic } from "../../../utils/enums";
import { UserActivityAdventureChain } from "./types";

interface TooltipQuest {
    questName: string;
    tactic: string;
    createdAt: string;
    isOwnQuest: boolean;
    creatorName?: string;
}

// Hovering a quest that belongs to an adventure describes the whole chain
// (with the hovered step highlighted); a standalone quest describes itself.
export type UserActivityTooltipContent =
    | { kind: "quest"; quest: TooltipQuest }
    | { kind: "adventure"; chain: UserActivityAdventureChain; activeQuestId?: string };

interface UserActivityTooltipProps {
    content: UserActivityTooltipContent;
    left: number;
    top: number;
}

const MAX_CHAIN_STEPS = 10;

const tacticLabel = (tactic: string) => TomeTactic[tactic as keyof typeof TomeTactic] || tactic;

const Diamond: FC<{ color: string }> = ({ color }) => (
    <span className="inline-block h-2.5 w-2.5 shrink-0 rotate-45 rounded-[2px]" style={{ backgroundColor: color }} />
);

export const UserActivityTooltip: FC<UserActivityTooltipProps> = ({ content, left, top }) => (
    <div
        className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-full bg-gray-800 border border-gray-700 rounded-lg shadow-lg p-3 text-sm whitespace-nowrap"
        style={{ left, top: top - 10 }}
    >
        {content.kind === "quest" ? (
            <>
                <p className="font-semibold text-gray-100">{content.quest.questName}</p>
                <div className="flex items-center gap-1.5 mt-1 text-gray-200">
                    <Diamond color={getTacticColor(content.quest.tactic)} />
                    <span>{tacticLabel(content.quest.tactic)}</span>
                </div>
                <p className="text-gray-400 mt-1">{moment(content.quest.createdAt).format("MMM D, h:mm A")}</p>
            </>
        ) : (
            <>
                <p className="font-semibold text-gray-100">{content.chain.adventureName}</p>
                <p className="text-gray-400 text-xs mb-2">
                    Adventure · {content.chain.steps.length} quest{content.chain.steps.length === 1 ? "" : "s"}
                </p>
                <ol className="flex flex-col gap-1.5">
                    {content.chain.steps.slice(0, MAX_CHAIN_STEPS).map((step, index) => (
                        <li
                            key={step.questId}
                            className={`flex items-center gap-2 ${step.questId === content.activeQuestId ? "text-gray-100 font-semibold" : "text-gray-300"}`}
                        >
                            <span className="w-4 text-right text-xs text-gray-500">{index + 1}</span>
                            <Diamond color={getTacticColor(step.tactic)} />
                            <span>{step.questName}</span>
                            <span className="text-xs text-gray-400">{tacticLabel(step.tactic)}</span>
                            <span className="text-xs text-gray-500">{moment(step.createdAt).format("MMM D, h:mm A")}</span>
                            {step.creatorName && <span className="text-xs text-gray-400">· {step.creatorName}</span>}
                        </li>
                    ))}
                </ol>
                {content.chain.steps.length > MAX_CHAIN_STEPS && (
                    <p className="text-xs text-gray-500 mt-1">
                        +{content.chain.steps.length - MAX_CHAIN_STEPS} more
                    </p>
                )}
            </>
        )}
    </div>
);
