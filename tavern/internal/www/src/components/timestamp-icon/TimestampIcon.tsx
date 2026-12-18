import { Clock } from "lucide-react";
import { formatDistance } from "date-fns";
import Tooltip from "../tavern-base-ui/Tooltip";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type TimestampStaleness = "fresh" | "recent" | "stale" | "old" | "unknown";

export function getTimestampStaleness(timestamp: string | null | undefined, now: Date = new Date()): TimestampStaleness {
    if (!timestamp) return "unknown";
    const time = new Date(timestamp).getTime();
    if (Number.isNaN(time)) return "unknown";
    const age = now.getTime() - time;
    if (age < 5 * MINUTE) return "fresh";
    if (age < HOUR) return "recent";
    if (age < DAY) return "stale";
    return "old";
}

const STALENESS_COLOR: Record<TimestampStaleness, string> = {
    fresh: "text-green-500",
    recent: "text-yellow-400",
    stale: "text-orange-500",
    old: "text-red-500",
    unknown: "text-gray-500",
};

type TimestampIconProps = {
    timestamp?: string | null;
    now?: Date;
    emptyLabel?: string;
};

/** Icon whose color reflects how old a timestamp is; hover shows the exact time. */
const TimestampIcon = ({ timestamp, now = new Date(), emptyLabel = "N/A" }: TimestampIconProps) => {
    const staleness = getTimestampStaleness(timestamp, now);
    let label = emptyLabel;
    if (timestamp) {
        const date = new Date(timestamp);
        label = Number.isNaN(date.getTime())
            ? "Invalid date"
            : `${formatDistance(date, now)} ago (${date.toLocaleString()})`;
    }

    return (
        <Tooltip label={label}>
            <span
                className={`inline-flex items-center ${STALENESS_COLOR[staleness]}`}
                aria-label={label}
                data-staleness={staleness}
                data-testid="timestamp-icon"
            >
                <Clock size={18} />
            </span>
        </Tooltip>
    );
};

export default TimestampIcon;
