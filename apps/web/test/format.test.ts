import { describe, expect, it } from "vitest";
import { lines, ms, pct, signed, werPct, when } from "@/lib/format";

describe("format", () => {
  it("formats rates, latency and WER", () => {
    expect(pct(null)).toBe("—");
    expect(pct(0.666)).toBe("67%");
    expect(ms(1234)).toBe("1,234 ms");
    expect(werPct(0.0476)).toBe("4.8%");
    expect(when("2026-12-07T10:20:30.000Z")).toBe("2026-12-07 10:20");
  });
  it("signs deltas", () => {
    expect(signed(120, "ms")).toBe("+120 ms");
    expect(signed(-0.015, "pct")).toBe("−1.5%");
    expect(signed(0, "ms")).toBe("±0 ms");
    expect(signed(null, "pct")).toBe("—");
  });
  it("splits phrase lists", () => {
    expect(lines(" बैलेंस \n\n sorry ")).toEqual(["बैलेंस", "sorry"]);
  });
});
