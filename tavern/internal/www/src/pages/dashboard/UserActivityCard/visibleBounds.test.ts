import { describe, it, expect } from "vitest";
import { computeVisibleBounds } from "./visibleBounds";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const windowOf = (days: number) => ({ start: 100 * DAY, end: 100 * DAY + days * DAY });

describe("computeVisibleBounds", () => {
    it("shows only an hour of data plus a 1h buffer either side (3h) inside a 1-day window", () => {
        const w = windowOf(1);
        const min = w.start + 10 * HOUR;
        const bounds = computeVisibleBounds({ window: w, minTimestamp: min, maxTimestamp: min + HOUR })!;

        expect(bounds.start).toBe(min - HOUR);
        expect(bounds.end).toBe(min + 2 * HOUR);
        expect(bounds.end - bounds.start).toBe(3 * HOUR);
    });

    it("scales the buffer with the window: 3 days gets 3h, 7 days gets 7h", () => {
        const three = windowOf(3);
        const t = three.start + DAY;
        const b3 = computeVisibleBounds({ window: three, minTimestamp: t, maxTimestamp: t })!;
        expect(b3.end - b3.start).toBe(6 * HOUR); // 3h either side of a single point

        const seven = windowOf(7);
        const s = seven.start + 3 * DAY;
        const b7 = computeVisibleBounds({ window: seven, minTimestamp: s, maxTimestamp: s })!;
        expect(b7.end - b7.start).toBe(14 * HOUR);
    });

    it("never extends outside the selected timeframe", () => {
        const w = windowOf(1);
        const bounds = computeVisibleBounds({
            window: w,
            minTimestamp: w.start + 10 * 60 * 1000,
            maxTimestamp: w.end - 10 * 60 * 1000,
        })!;

        expect(bounds).toEqual(w);
    });

    it("falls back to the whole window when there is no data", () => {
        const w = windowOf(7);
        expect(computeVisibleBounds({ window: w })).toEqual(w);
    });

    it("pads 'All' by at least an hour each side, or 5% of the span if larger", () => {
        const min = 1000 * DAY;
        const short = computeVisibleBounds({ minTimestamp: min, maxTimestamp: min + HOUR })!;
        expect(short).toEqual({ start: min - HOUR, end: min + 2 * HOUR });

        const long = computeVisibleBounds({ minTimestamp: min, maxTimestamp: min + 20 * DAY })!;
        expect(long.start).toBe(min - DAY);
        expect(long.end).toBe(min + 21 * DAY);
    });

    it("returns undefined for 'All' with no data so the caller can fall back", () => {
        expect(computeVisibleBounds({})).toBeUndefined();
    });
});
