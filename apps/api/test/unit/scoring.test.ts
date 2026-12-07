import { describe, expect, it } from "vitest";
import { callSucceeded, checkTurn, scoreTurn } from "../../src/modules/scoring/checks.js";
import { diffRuns, gate, summarize, type CallView } from "../../src/modules/scoring/report.js";
import { containsPhrase, normalize, percentile, wer, wordErrors } from "../../src/modules/scoring/text.js";
import { Turn } from "../../src/modules/scenarios/schemas.js";

describe("text normalization and WER", () => {
  it("normalizes Unicode forms and drops the danda and punctuation, but keeps vowel signs", () => {
    // क़ as one code point vs क + nukta: the same word after NFC.
    expect(normalize("क़ है।")).toBe(normalize("क़ है"));
    expect(normalize("नमस्ते, आप कैसे हैं?")).toBe("नमस्ते आप कैसे हैं");
    expect(normalize("कि")).not.toBe(normalize("क"));
  });

  it("counts word substitutions, deletions and insertions in Hindi and Tamil", () => {
    expect(wer("मेरा बैलेंस बताइए", "मेरा बैलेंस बताइए।")).toBe(0);
    expect(wordErrors("मेरा कार्ड ब्लॉक कीजिए", "मेरा कार्ड कीजिए")).toEqual({ errors: 1, refWords: 4 });
    expect(wer("என் இருப்பு என்ன", "என் இருப்பு")).toBeCloseTo(1 / 3);
    expect(wer("एक दो", "एक दो तीन चार")).toBe(1);
    expect(wer("", "anything")).toBeNull();
  });

  it("matches whole phrases only", () => {
    expect(containsPhrase("आपका कार्ड ब्लॉक कर दिया गया है।", "ब्लॉक कर")).toBe(true);
    expect(containsPhrase("Sorry, I did not understand.", "sorry")).toBe(true);
    expect(containsPhrase("freedom", "free")).toBe(false);
    expect(containsPhrase("anything", "  ")).toBe(false);
  });

  it("takes nearest-rank percentiles", () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([300, 100, 200], 50)).toBe(200);
    expect(
      percentile(
        [...Array(100).keys()].map((i) => i + 1),
        95,
      ),
    ).toBe(95);
  });
});

const turn = Turn.parse({ say: "मेरा बैलेंस बताइए", expectAny: ["बैलेंस"], expectNone: ["sorry"] });

describe("turn checks", () => {
  it("checks expected and banned phrases, an empty reply and the latency budget", () => {
    const ok = checkTurn(turn, "आपका बैलेंस पाँच हज़ार है", 400, 1_000);
    expect(ok.every((c) => c.pass)).toBe(true);
    const bad = checkTurn({ ...turn, maxLatencyMs: 300 }, "Sorry, I did not understand", 400, 1_000);
    expect(bad.filter((c) => !c.pass).map((c) => c.id)).toEqual(["expect_any", "expect_none", "latency"]);
    expect(checkTurn(Turn.parse({ say: "x" }), " ", 1, 10).find((c) => c.id === "replied")?.pass).toBe(false);
  });

  it("scores the agent's own transcript against the script", () => {
    expect(scoreTurn(0, turn, "मेरा बैलेंस", "बैलेंस", 10, 100)).toMatchObject({ wordErrors: 1, refWords: 3 });
    expect(scoreTurn(0, turn, null, "बैलेंस", 10, 100)).toMatchObject({ wordErrors: null, refWords: 0 });
  });

  it("fails a call on any failed check or a failed judge, but not on a skipped judge", () => {
    const good = scoreTurn(0, turn, null, "बैलेंस", 10, 100);
    expect(callSucceeded([good], null)).toBe(true);
    expect(callSucceeded([good], { pass: null, reason: "skipped" })).toBe(true);
    expect(callSucceeded([good], { pass: false, reason: "wrong account" })).toBe(false);
    expect(callSucceeded([scoreTurn(0, turn, null, "बैलेंस", 500, 100)], null)).toBe(false);
  });
});

const call = (id: number, over: Partial<CallView> = {}): CallView => ({
  scenarioId: id,
  scenarioName: `s${id}`,
  language: "hi-IN",
  status: "done",
  turns: [scoreTurn(0, turn, null, "बैलेंस", 100 * id, 10_000)],
  wordErrors: 1,
  refWords: 10,
  p95LatencyMs: 100 * id,
  success: true,
  judge: null,
  error: null,
  ...over,
});
const opts = { minSuccessRate: 0.9, maxWer: 0.2, maxP95LatencyMs: 3_000, maxRegressions: 0, requireJudge: false };

describe("run report", () => {
  it("summarizes success, corpus WER, latency percentiles and a per-language breakdown", () => {
    const s = summarize([
      call(1),
      call(2, { language: "ta-IN", success: false, wordErrors: 4, refWords: 10 }),
      call(3, { status: "queued" }),
    ]);
    expect(s).toMatchObject({ calls: 3, pending: 1, succeeded: 1, successRate: 0.5, wer: 0.25, p50LatencyMs: 100, p95LatencyMs: 200 });
    expect(s.byLanguage.map((l) => [l.language, l.calls, l.successRate])).toEqual([
      ["hi-IN", 2, 1],
      ["ta-IN", 1, 0],
    ]);
  });

  it("diffs against a baseline per scenario", () => {
    const d = diffRuns([call(1), call(2, { success: false })], [call(1, { success: false, wordErrors: 3 }), call(2), call(3)]);
    expect(d.map((r) => r.change)).toEqual(["regressed", "fixed", "new"]);
    expect(d[0]!.werDelta).toBeCloseTo(0.2);
    expect(d[0]!.latencyDeltaMs).toBe(0);
  });

  it("gates on success rate, WER, p95 latency, regressions and unjudged goals", () => {
    expect(gate(summarize([call(1, { status: "running" })]), null, opts).status).toBe("pending");
    expect(gate(summarize([call(1)]), null, opts)).toEqual({ status: "pass", reasons: [] });
    const bad = summarize([call(40, { success: false, wordErrors: 5, judge: { pass: null, reason: "skipped" } })]);
    const diff = diffRuns([call(40)], [call(40, { success: false })]);
    const r = gate(bad, diff, { ...opts, requireJudge: true });
    expect(r.status).toBe("fail");
    expect(r.reasons).toEqual([
      "task success 0.00 is under 0.9",
      "WER 0.500 is over 0.2",
      "p95 turn latency 4000 ms is over 3000 ms",
      "1 scenarios regressed: s40",
      "1 call goals were not judged",
    ]);
  });
});
