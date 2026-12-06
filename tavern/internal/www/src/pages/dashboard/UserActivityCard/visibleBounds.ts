const HOUR_MS = 60 * 60 * 1000;

// "All" has no window to be proportional to, so pad by a share of the data span.
const ALL_RANGE_PADDING_RATIO = 0.05;

// Each timeframe is padded in proportion to its size (1 hour for a 1-day
// window, ~3 hours for 3 days, and so on), never less than an hour.
const WINDOW_BUFFER_RATIO = 1 / 24;

export interface TimeBounds {
    start: number;
    end: number;
}

interface VisibleBoundsInput {
    /** The selected timeframe, or undefined for "All". */
    window?: TimeBounds;
    /** Earliest/latest quest timestamp in the data, if any. */
    minTimestamp?: number;
    maxTimestamp?: number;
}

// Fits the timeline to the data instead of the whole selected timeframe: if
// there's only an hour of activity in a 1-day window, show that hour plus a
// buffer either side rather than 24 hours of empty grid. The result is always
// clamped inside the selected timeframe.
export const computeVisibleBounds = ({ window, minTimestamp, maxTimestamp }: VisibleBoundsInput): TimeBounds | undefined => {
    const hasData = minTimestamp !== undefined && maxTimestamp !== undefined;

    if (!window) {
        if (!hasData) return undefined;
        const buffer = Math.max(HOUR_MS, (maxTimestamp - minTimestamp) * ALL_RANGE_PADDING_RATIO);
        return { start: minTimestamp - buffer, end: maxTimestamp + buffer };
    }

    if (!hasData) return window;

    const buffer = Math.max(HOUR_MS, (window.end - window.start) * WINDOW_BUFFER_RATIO);
    const start = Math.max(window.start, minTimestamp - buffer);
    const end = Math.min(window.end, maxTimestamp + buffer);
    return end > start ? { start, end } : window;
};
