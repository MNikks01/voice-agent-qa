import type { Metadata } from "next";
import { z } from "zod";
import { apiGet, configured, ScenarioSchema } from "@/lib/api";
import { ScenarioBuilder } from "./ScenarioBuilder";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Scenarios" };

export default async function ScenariosPage() {
  if (!configured()) return <p className="text-zinc-600">Set WEB_API_KEY and restart the web app.</p>;
  const scenarios = (await apiGet("/v1/scenarios?limit=100", z.object({ scenarios: z.array(ScenarioSchema) })))?.scenarios ?? [];
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Scenarios</h1>
        <p className="max-w-2xl text-zinc-600 dark:text-zinc-400">
          A scenario is a scripted caller in one language. Each turn can require phrases in the agent&apos;s reply, ban others (an English
          fallback, &quot;I didn&apos;t understand&quot;) and set a latency budget. The goal is judged over the whole call.
        </p>
      </section>
      <ScenarioBuilder />
      <div className="grid gap-4 md:grid-cols-2">
        {scenarios.map((s) => (
          <section key={s.id} aria-label={s.name} className="space-y-2 rounded-lg border border-zinc-200 p-4 text-sm dark:border-zinc-800">
            <h2 className="font-semibold">
              {s.name}{" "}
              <span className="font-normal text-zinc-500">
                · {s.language} · {s.maxLatencyMs} ms budget
              </span>
            </h2>
            {s.goal && <p className="text-zinc-600 dark:text-zinc-400">Goal: {s.goal}</p>}
            <ol className="list-decimal space-y-1 pl-5">
              {s.turns.map((t, i) => (
                <li key={i}>
                  <span lang={s.language}>{t.say}</span>
                  {t.expectAny.length > 0 && <span className="text-zinc-500"> → expects {t.expectAny.join(" / ")}</span>}
                </li>
              ))}
            </ol>
          </section>
        ))}
        {!scenarios.length && <p className="text-zinc-500">No scenarios yet.</p>}
      </div>
    </div>
  );
}
