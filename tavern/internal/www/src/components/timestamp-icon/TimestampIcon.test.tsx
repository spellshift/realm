import { describe, it, expect } from "vitest";
import { getTimestampStaleness } from "./TimestampIcon";

describe("getTimestampStaleness", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    it("classifies by age", () => {
        expect(getTimestampStaleness("2026-01-01T11:58:00Z", now)).toBe("fresh");
        expect(getTimestampStaleness("2026-01-01T11:30:00Z", now)).toBe("recent");
        expect(getTimestampStaleness("2026-01-01T06:00:00Z", now)).toBe("stale");
        expect(getTimestampStaleness("2025-12-30T12:00:00Z", now)).toBe("old");
    });
    it("handles missing/invalid", () => {
        expect(getTimestampStaleness(null, now)).toBe("unknown");
        expect(getTimestampStaleness("garbage", now)).toBe("unknown");
    });
});
