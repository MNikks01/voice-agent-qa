import { z } from "zod";

/** The languages Sarvam's TTS (Bulbul) can speak, so every scenario can run as audio. */
export const LANGUAGES = ["hi-IN", "ta-IN", "te-IN", "kn-IN", "ml-IN", "mr-IN", "gu-IN", "bn-IN", "pa-IN", "od-IN", "en-IN"] as const;
export const Language = z.enum(LANGUAGES);
export type Language = z.infer<typeof Language>;

/** Turns per scenario; also sizes the worker lease. */
export const MAX_TURNS = 20;

const Phrases = z.array(z.string().trim().min(1).max(200)).max(20).default([]);

export const Turn = z.object({
  /** What the simulated caller says, in the scenario's language and script. */
  say: z.string().trim().min(1).max(1_000),
  /** The agent's reply must contain at least one of these phrases (empty: no check). */
  expectAny: Phrases,
  /** The agent's reply must contain none of these, e.g. an English fallback or "I didn't understand". */
  expectNone: Phrases,
  /** Overrides the scenario's latency budget for this turn. */
  maxLatencyMs: z.number().int().min(50).max(60_000).optional(),
});
export type Turn = z.infer<typeof Turn>;

export const NewScenario = z.object({
  name: z.string().trim().min(1).max(200),
  language: Language,
  persona: z.string().trim().max(1_000).default(""),
  /** What the call must achieve, checked by the LLM judge over the whole transcript. Empty: rule checks only. */
  goal: z.string().trim().max(1_000).default(""),
  turns: z.array(Turn).min(1).max(MAX_TURNS),
  maxLatencyMs: z.number().int().min(50).max(60_000).default(2_500),
});
export type NewScenario = z.infer<typeof NewScenario>;

export const ScenarioQuery = z.object({ language: Language.optional() });
