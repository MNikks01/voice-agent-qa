"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { apiPost } from "@/lib/api";

export type FormState = { error: string | null; created: number; secret?: string };

/** Parses the JSON a client form put in its hidden field; the API validates the shape. */
function body(form: FormData, field: string): unknown {
  const raw = form.get(field);
  if (typeof raw !== "string") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Creates an agent and shows its signing secret once, on the form. */
export async function createAgent(prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/agents", { name: form.get("name"), url: form.get("url"), mode: form.get("mode") });
  if (!res.ok) return { ...prev, error: res.error, secret: undefined };
  revalidatePath("/");
  const secret = z.object({ signingSecret: z.string() }).safeParse(res.data);
  return { error: null, created: prev.created + 1, secret: secret.success ? secret.data.signingSecret : undefined };
}

/** Creates a scenario from the builder; the API's 400 message is shown on the form. */
export async function createScenario(prev: FormState, form: FormData): Promise<FormState> {
  const scenario = body(form, "scenario");
  if (scenario === undefined) return { ...prev, error: "The form sent invalid data" };
  const res = await apiPost("/v1/scenarios", scenario);
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath("/scenarios");
  return { error: null, created: prev.created + 1 };
}

const Started = z.object({ id: z.number() });

/** Queues a regression run, then opens it. */
export async function startRun(prev: FormState, form: FormData): Promise<FormState> {
  const baseline = Number(form.get("baselineRunId"));
  const language = form.get("language");
  const res = await apiPost("/v1/runs", {
    agentId: Number(form.get("agentId")),
    label: form.get("label") ?? "",
    ...(baseline > 0 ? { baselineRunId: baseline } : {}),
    ...(typeof language === "string" && language ? { language } : {}),
  });
  if (!res.ok) return { ...prev, error: res.error };
  const run = Started.safeParse(res.data);
  if (!run.success) return { ...prev, error: "The API returned an unexpected reply" };
  redirect(`/runs/${run.data.id}`);
}
