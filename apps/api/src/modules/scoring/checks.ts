import type { Turn } from "../scenarios/schemas.js";
import { containsPhrase, wordErrors } from "./text.js";

export interface Check {
  id: "expect_any" | "expect_none" | "latency" | "replied";
  pass: boolean;
  detail: string;
}

/** One played turn: what the caller said, what the agent heard and replied, and how long it took. */
export interface TurnResult {
  index: number;
  say: string;
  /** The agent's own transcript of the caller (its ASR), when it reports one. */
  heard: string | null;
  reply: string;
  latencyMs: number;
  /** Word errors of `heard` against `say`; null when the agent reported no transcript. */
  wordErrors: number | null;
  refWords: number;
  checks: Check[];
}

/** Rule checks for one turn: expected phrases, banned phrases, a non-empty reply and the latency budget. */
export function checkTurn(turn: Turn, reply: string, latencyMs: number, budgetMs: number): Check[] {
  const checks: Check[] = [];
  const limit = turn.maxLatencyMs ?? budgetMs;
  checks.push({ id: "replied", pass: reply.trim().length > 0, detail: reply.trim() ? "agent replied" : "empty reply" });
  if (turn.expectAny.length) {
    const hit = turn.expectAny.find((p) => containsPhrase(reply, p));
    checks.push({
      id: "expect_any",
      pass: hit !== undefined,
      detail: hit ? `said "${hit}"` : `said none of: ${turn.expectAny.join(", ")}`,
    });
  }
  if (turn.expectNone.length) {
    const hit = turn.expectNone.find((p) => containsPhrase(reply, p));
    checks.push({ id: "expect_none", pass: hit === undefined, detail: hit ? `said "${hit}"` : "no banned phrase" });
  }
  checks.push({ id: "latency", pass: latencyMs <= limit, detail: `${latencyMs} ms (budget ${limit} ms)` });
  return checks;
}

export function scoreTurn(index: number, turn: Turn, heard: string | null, reply: string, latencyMs: number, budgetMs: number): TurnResult {
  const asr = heard === null ? null : wordErrors(turn.say, heard);
  return {
    index,
    say: turn.say,
    heard,
    reply,
    latencyMs,
    wordErrors: asr?.errors ?? null,
    refWords: asr ? asr.refWords : 0,
    checks: checkTurn(turn, reply, latencyMs, budgetMs),
  };
}

export type JudgeVerdict = { pass: boolean | null; reason: string };

/**
 * A call succeeds when every rule check on every turn passes and the judge (when there is a goal and it ran) passes.
 * A skipped judge does not fail the call; the gate can require a judged goal instead.
 */
export function callSucceeded(turns: TurnResult[], judge: JudgeVerdict | null): boolean {
  return turns.every((t) => t.checks.every((c) => c.pass)) && judge?.pass !== false;
}
