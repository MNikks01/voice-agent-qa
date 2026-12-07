import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const AgentSchema = z.object({
  id: z.number(),
  name: z.string(),
  url: z.string(),
  mode: z.enum(["text", "audio"]),
  createdAt: z.string(),
});
export type Agent = z.infer<typeof AgentSchema>;

const TurnSchema = z.object({
  say: z.string(),
  expectAny: z.array(z.string()),
  expectNone: z.array(z.string()),
  maxLatencyMs: z.number().optional(),
});
export const ScenarioSchema = z.object({
  id: z.number(),
  name: z.string(),
  language: z.string(),
  persona: z.string(),
  goal: z.string(),
  turns: z.array(TurnSchema),
  maxLatencyMs: z.number(),
  createdAt: z.string(),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

const RunBase = z.object({
  id: z.number(),
  agentId: z.number(),
  agentName: z.string(),
  mode: z.enum(["text", "audio"]),
  label: z.string(),
  baselineRunId: z.number().nullable(),
  status: z.enum(["queued", "done"]),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export const RunListSchema = z.object({
  runs: z.array(RunBase.extend({ calls: z.number(), succeeded: z.number(), successRate: z.number().nullable() })),
});
export type RunRow = z.infer<typeof RunListSchema>["runs"][number];

const Stats = z.object({
  calls: z.number(),
  succeeded: z.number(),
  successRate: z.number().nullable(),
  wer: z.number().nullable(),
  p50LatencyMs: z.number().nullable(),
  p95LatencyMs: z.number().nullable(),
});
export const RunSchema = RunBase.extend({
  summary: Stats.extend({
    pending: z.number(),
    errors: z.number(),
    unjudged: z.number(),
    byLanguage: z.array(Stats.extend({ language: z.string() })),
  }),
});
export type Run = z.infer<typeof RunSchema>;

const Check = z.object({ id: z.string(), pass: z.boolean(), detail: z.string() });
const TurnResult = z.object({
  index: z.number(),
  say: z.string(),
  heard: z.string().nullable(),
  reply: z.string(),
  latencyMs: z.number(),
  wordErrors: z.number().nullable(),
  refWords: z.number(),
  checks: z.array(Check),
});
export type TurnResult = z.infer<typeof TurnResult>;
export const CallsSchema = z.object({
  calls: z.array(
    z.object({
      id: z.number(),
      scenarioId: z.number(),
      scenarioName: z.string(),
      language: z.string(),
      status: z.enum(["queued", "running", "done", "failed"]),
      turns: z.array(TurnResult).nullable(),
      wordErrors: z.number().nullable(),
      refWords: z.number().nullable(),
      p95LatencyMs: z.number().nullable(),
      success: z.boolean().nullable(),
      judge: z.object({ pass: z.boolean().nullable(), reason: z.string() }).nullable(),
      error: z.string().nullable(),
    }),
  ),
});
export type Call = z.infer<typeof CallsSchema>["calls"][number];

const Side = z.object({ success: z.boolean().nullable(), wer: z.number().nullable(), p95LatencyMs: z.number().nullable() });
export const DiffSchema = z.object({
  scenarios: z.array(
    z.object({
      scenarioId: z.number(),
      scenarioName: z.string(),
      change: z.enum(["regressed", "fixed", "same", "new"]),
      baseline: Side.nullable(),
      candidate: Side,
      werDelta: z.number().nullable(),
      latencyDeltaMs: z.number().nullable(),
    }),
  ),
});
export type DiffRow = z.infer<typeof DiffSchema>["scenarios"][number];

export const GateSchema = z.object({ status: z.enum(["pending", "pass", "fail"]), reasons: z.array(z.string()) });

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

/** Server-side POST for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
export async function apiPost(
  path: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const res = await call(path, { method: "POST", body: JSON.stringify(body) }, fetchImpl);
  if (res.ok) return { ok: true, data: await res.json().catch(() => null) };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "criteria: Too small: expected number to be >=1".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
