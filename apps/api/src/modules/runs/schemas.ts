import { z } from "zod";
import { Language } from "../scenarios/schemas.js";

const Id = z.number().int().positive();

export const NewRun = z.object({
  agentId: Id,
  /** What changed in the agent, e.g. a git SHA or model version, shown on the dashboard. */
  label: z.string().trim().max(200).default(""),
  /** Scenarios to call; absent means all of the key's scenarios (optionally one language). */
  scenarioIds: z
    .array(Id)
    .min(1)
    .max(1_000)
    .refine((ids) => new Set(ids).size === ids.length, { message: "scenarioIds must be unique" })
    .optional(),
  language: Language.optional(),
  /** A finished earlier run to diff against: regressions, WER and latency deltas per scenario. */
  baselineRunId: Id.optional(),
});
export type NewRun = z.infer<typeof NewRun>;

export const RunListQuery = z.object({ agentId: z.coerce.number().int().positive().optional() });

export const GateQuery = z.object({
  minSuccessRate: z.coerce.number().min(0).max(1).default(0.9),
  maxWer: z.coerce.number().min(0).max(10).default(0.2),
  maxP95LatencyMs: z.coerce.number().int().min(1).default(3_000),
  maxRegressions: z.coerce.number().int().min(0).default(0),
  requireJudge: z.stringbool().default(false),
});
