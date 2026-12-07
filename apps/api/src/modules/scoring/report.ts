import type { JudgeVerdict, TurnResult } from "./checks.js";
import { percentile } from "./text.js";

export interface CallView {
  scenarioId: number;
  scenarioName: string;
  language: string;
  status: "queued" | "running" | "done" | "failed";
  turns: TurnResult[] | null;
  wordErrors: number | null;
  refWords: number | null;
  p95LatencyMs: number | null;
  success: boolean | null;
  judge: JudgeVerdict | null;
  error: string | null;
}

const ratio = (n: number, d: number) => (d ? n / d : null);

function stats(calls: CallView[]) {
  const done = calls.filter((c) => c.status === "done" || c.status === "failed");
  const latencies = done.flatMap((c) => (c.turns ?? []).map((t) => t.latencyMs));
  const asr = done.filter((c) => c.refWords);
  return {
    calls: calls.length,
    succeeded: done.filter((c) => c.success).length,
    successRate: ratio(done.filter((c) => c.success).length, done.length),
    /** Corpus WER: all word errors over all reference words, so long turns weigh more than short ones. */
    wer: ratio(
      asr.reduce((s, c) => s + c.wordErrors!, 0),
      asr.reduce((s, c) => s + c.refWords!, 0),
    ),
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
  };
}

export function summarize(calls: CallView[]) {
  const done = calls.filter((c) => c.status === "done" || c.status === "failed");
  const languages = [...new Set(calls.map((c) => c.language))].sort();
  return {
    ...stats(calls),
    pending: calls.length - done.length,
    /** Calls that ended without a transcript: the agent or a speech API kept failing, or the worker gave up. */
    errors: done.filter((c) => c.error !== null).length,
    /** Calls with a goal the judge could not check (no Anthropic key). */
    unjudged: done.filter((c) => c.judge?.pass === null).length,
    byLanguage: languages.map((language) => ({ language, ...stats(calls.filter((c) => c.language === language)) })),
  };
}
export type Summary = ReturnType<typeof summarize>;

export type Change = "regressed" | "fixed" | "same" | "new";

/** Scenario-by-scenario comparison with a baseline run: success flips, WER and p95 latency deltas. */
export function diffRuns(baseline: CallView[], candidate: CallView[]) {
  const before = new Map(baseline.map((c) => [c.scenarioId, c]));
  const callWer = (c: CallView | null | undefined) => (c?.refWords ? c.wordErrors! / c.refWords : null);
  return candidate.map((c) => {
    const b = before.get(c.scenarioId) ?? null;
    const change: Change = !b ? "new" : b.success && c.success === false ? "regressed" : !b.success && c.success ? "fixed" : "same";
    const w0 = callWer(b);
    const w1 = callWer(c);
    return {
      scenarioId: c.scenarioId,
      scenarioName: c.scenarioName,
      language: c.language,
      change,
      baseline: b && { success: b.success, wer: w0, p95LatencyMs: b.p95LatencyMs },
      candidate: { success: c.success, wer: w1, p95LatencyMs: c.p95LatencyMs },
      werDelta: w0 !== null && w1 !== null ? w1 - w0 : null,
      latencyDeltaMs: b?.p95LatencyMs != null && c.p95LatencyMs !== null ? c.p95LatencyMs - b.p95LatencyMs : null,
    };
  });
}
export type DiffRow = ReturnType<typeof diffRuns>[number];

export interface GateOptions {
  minSuccessRate: number;
  /** Corpus WER of the agent's ASR; unchecked when the agent reports no transcripts. */
  maxWer: number;
  maxP95LatencyMs: number;
  maxRegressions: number;
  /** Fail when any goal went unjudged, so a missing Anthropic key cannot pass a release silently. */
  requireJudge: boolean;
}

/** The release gate CI calls: pending until every call ends, then pass or fail with every reason. */
export function gate(summary: Summary, diff: DiffRow[] | null, o: GateOptions) {
  if (summary.pending > 0) return { status: "pending" as const, reasons: [`${summary.pending} calls still running`] };
  const reasons: string[] = [];
  if (summary.successRate === null || summary.successRate < o.minSuccessRate)
    reasons.push(`task success ${summary.successRate === null ? "n/a" : summary.successRate.toFixed(2)} is under ${o.minSuccessRate}`);
  if (summary.wer !== null && summary.wer > o.maxWer) reasons.push(`WER ${summary.wer.toFixed(3)} is over ${o.maxWer}`);
  if (summary.p95LatencyMs !== null && summary.p95LatencyMs > o.maxP95LatencyMs)
    reasons.push(`p95 turn latency ${summary.p95LatencyMs} ms is over ${o.maxP95LatencyMs} ms`);
  const regressed = (diff ?? []).filter((d) => d.change === "regressed").map((d) => d.scenarioName);
  if (regressed.length > o.maxRegressions) reasons.push(`${regressed.length} scenarios regressed: ${regressed.join(", ")}`);
  if (o.requireJudge && summary.unjudged) reasons.push(`${summary.unjudged} call goals were not judged`);
  return { status: reasons.length ? ("fail" as const) : ("pass" as const), reasons };
}
