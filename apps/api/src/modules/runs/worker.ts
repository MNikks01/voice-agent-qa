import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { AgentError, type CallOptions } from "../agents/endpoint.js";
import { AgentReply } from "../agents/schemas.js";
import { LlmError, type Llm } from "../llm/claude.js";
import { callSucceeded, scoreTurn, type JudgeVerdict, type TurnResult } from "../scoring/checks.js";
import { percentile } from "../scoring/text.js";
import { SpeechError, type Speech } from "../speech/sarvam.js";
import type { ClaimedCall, RunRepository } from "./repository.js";

export type PostTurn = (url: string, secret: string, payload: unknown, o: CallOptions) => Promise<{ body: unknown; latencyMs: number }>;

export interface CallWorkerDeps {
  repo: RunRepository;
  postTurn: PostTurn;
  speech: Speech;
  llm: Llm;
  metrics: Metrics;
  log: { error(obj: object, msg: string): void };
  maxAttempts: number;
  agent: CallOptions;
  random?: () => number;
}

type Step = "tts" | "agent" | "stt" | "judge";

/**
 * Plays one scenario against the agent, turn by turn: the caller's line goes out as text, or as Sarvam TTS audio for an
 * audio agent, and a spoken reply comes back through Sarvam STT. Latency is the agent's round trip only. The finished
 * transcript is rule-checked per turn and the goal judged once. A retryable failure re-queues the whole call with
 * backoff under a new call id, since a half-finished conversation cannot be resumed.
 */
export async function processCall(call: ClaimedCall, d: CallWorkerDeps): Promise<void> {
  if (call.attempts > d.maxAttempts) return d.repo.fail(call, `gave up after ${d.maxAttempts} attempts`);
  const { scenario, agent } = call;
  const callId = `vqa-${call.runId}-${call.id}-${call.attempts}`;
  const turns: TurnResult[] = [];
  let step: Step = "agent";
  const track = <T>(dependency: string, s: Step, fn: () => Promise<T>) => {
    step = s;
    return d.metrics.track(dependency, fn);
  };

  try {
    for (const [index, turn] of scenario.turns.entries()) {
      const audio = agent.mode === "audio" ? await track("sarvam", "tts", () => d.speech.tts(turn.say, scenario.language)) : null;
      const payload = {
        callId,
        turn: index,
        language: scenario.language,
        ...(audio === null ? { text: turn.say } : { audio: { format: "wav", base64: audio } }),
      };
      const { body, latencyMs } = await track("agent", "agent", () => d.postTurn(agent.url, agent.secret, payload, d.agent));
      d.metrics.turnLatency.observe(latencyMs / 1000);
      const parsed = AgentReply.safeParse(body);
      if (!parsed.success) throw new AgentError("agent reply does not match the turn contract", false);
      const reply = parsed.data;
      let text = reply.text ?? "";
      if (reply.audio && !reply.text) text = await track("sarvam", "stt", () => d.speech.stt(reply.audio!.base64, scenario.language));
      turns.push(scoreTurn(index, turn, reply.heard ?? null, text, latencyMs, scenario.maxLatencyMs));
    }

    let judge: JudgeVerdict | null = null;
    if (scenario.goal) {
      if (d.llm.enabled) {
        step = "judge";
        judge = await d.metrics.track("anthropic", () =>
          d.llm.judgeGoal({ language: scenario.language, persona: scenario.persona, goal: scenario.goal, turns }),
        );
      } else judge = { pass: null, reason: "skipped: ANTHROPIC_API_KEY is not set" };
    }

    const asr = turns.filter((t) => t.wordErrors !== null);
    const success = callSucceeded(turns, judge);
    d.metrics.calls.inc({ outcome: success ? "succeeded" : "failed" });
    await d.repo.complete(call, {
      turns,
      wordErrors: asr.length ? asr.reduce((s, t) => s + t.wordErrors!, 0) : null,
      refWords: asr.length ? asr.reduce((s, t) => s + t.refWords, 0) : null,
      p95LatencyMs: percentile(
        turns.map((t) => t.latencyMs),
        95,
      ),
      success,
      judge,
    });
  } catch (err) {
    const known = err instanceof AgentError || err instanceof SpeechError || err instanceof LlmError;
    const retry = known && err.retryable && call.attempts < d.maxAttempts;
    if (!known) d.log.error({ err, callId: call.id }, "call crashed");
    const message = known ? `${step} (turn ${turns.length + (step === "judge" ? 0 : 1)}): ${err.message}` : "unexpected error";
    if (retry) return d.repo.retry(call.id, backoffMs(call.attempts, d.random), message);
    d.metrics.calls.inc({ outcome: "error" });
    return d.repo.fail(call, message, turns);
  }
}
