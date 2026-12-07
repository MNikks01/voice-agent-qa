import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, CallsSchema, DiffSchema, GateSchema, Id, RunSchema, type Call, type DiffRow } from "@/lib/api";
import { ms, pct, signed, werPct, when } from "@/lib/format";
import { Badge, Table, Td } from "../../ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Run" };

const changeTone = { regressed: "bad", fixed: "good", same: "neutral", new: "neutral" } as const;

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function CallCard({ call, diff }: { call: Call; diff: DiffRow | undefined }) {
  const wer = call.refWords ? (call.wordErrors ?? 0) / call.refWords : null;
  return (
    <article aria-label={call.scenarioName} className="space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{call.scenarioName}</h3>
        <span className="text-sm text-zinc-500">{call.language}</span>
        <Badge tone={call.success ? "good" : call.success === false ? "bad" : "neutral"}>
          {call.success ? "success" : call.success === false ? "failed" : call.status}
        </Badge>
        {diff && <Badge tone={changeTone[diff.change]}>{diff.change}</Badge>}
        <span className="text-sm text-zinc-500">
          WER {werPct(wer)} · p95 {ms(call.p95LatencyMs)}
          {diff && diff.change !== "new" && ` · vs baseline: WER ${signed(diff.werDelta, "pct")}, p95 ${signed(diff.latencyDeltaMs, "ms")}`}
        </span>
      </header>
      {call.error && <p className="text-sm text-red-700 dark:text-red-400">{call.error}</p>}
      {call.judge && (
        <p className="text-sm">
          Goal:{" "}
          <Badge tone={call.judge.pass ? "good" : call.judge.pass === false ? "bad" : "neutral"}>
            {call.judge.pass === null ? "not judged" : call.judge.pass ? "met" : "missed"}
          </Badge>{" "}
          <span className="text-zinc-600 dark:text-zinc-400">{call.judge.reason}</span>
        </p>
      )}
      {call.turns && call.turns.length > 0 && (
        <Table head={["#", "Caller said", "Agent heard", "Agent replied", "Latency", "Checks"]}>
          {call.turns.map((t) => (
            <tr key={t.index}>
              <Td className="tabular-nums">{t.index + 1}</Td>
              <Td>
                <span lang={call.language}>{t.say}</span>
              </Td>
              <Td>
                {t.heard === null ? (
                  "—"
                ) : (
                  <>
                    <span lang={call.language}>{t.heard}</span>
                    <span className="block text-xs text-zinc-500">
                      {t.wordErrors} of {t.refWords} words wrong
                    </span>
                  </>
                )}
              </Td>
              <Td>
                <span lang={call.language}>{t.reply}</span>
              </Td>
              <Td className="tabular-nums">{ms(t.latencyMs)}</Td>
              <Td>
                <ul className="space-y-1">
                  {t.checks.map((c) => (
                    <li key={c.id} className={c.pass ? "text-zinc-500" : "text-red-700 dark:text-red-400"}>
                      {c.pass ? "✓" : "✗"} {c.id}: {c.detail}
                    </li>
                  ))}
                </ul>
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </article>
  );
}

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Id.safeParse((await params).id);
  if (!id.success) notFound();
  const run = await apiGet(`/v1/runs/${id.data}`, RunSchema);
  if (!run) notFound();
  const [calls, gate, diff] = await Promise.all([
    apiGet(`/v1/runs/${run.id}/calls?limit=100`, CallsSchema),
    apiGet(`/v1/runs/${run.id}/gate`, GateSchema),
    run.baselineRunId === null ? null : apiGet(`/v1/runs/${run.id}/diff`, DiffSchema),
  ]);
  const s = run.summary;
  const byScenario = new Map((diff?.scenarios ?? []).map((d) => [d.scenarioId, d]));
  return (
    <div className="space-y-6">
      <section className="space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">
          Run #{run.id}: {run.agentName}
          {run.label && ` · ${run.label}`}
        </h1>
        <p className="text-sm text-zinc-500">
          {run.mode} mode · started {when(run.createdAt)} UTC
          {run.baselineRunId !== null && (
            <>
              {" "}
              · baseline{" "}
              <Link href={`/runs/${run.baselineRunId}`} className="underline">
                #{run.baselineRunId}
              </Link>
            </>
          )}
        </p>
      </section>
      <section aria-label="Summary" className="space-y-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">Release gate:</span>
          <Badge tone={gate?.status === "pass" ? "good" : gate?.status === "fail" ? "bad" : "neutral"}>{gate?.status ?? "—"}</Badge>
          <span className="text-sm text-zinc-600 dark:text-zinc-400">{gate?.reasons.join("; ")}</span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Stat label="Task success" value={`${pct(s.successRate)} (${s.succeeded}/${s.calls - s.pending})`} />
          <Stat label="Agent ASR WER" value={werPct(s.wer)} />
          <Stat label="p50 turn latency" value={ms(s.p50LatencyMs)} />
          <Stat label="p95 turn latency" value={ms(s.p95LatencyMs)} />
          <Stat label="Pending / errors" value={`${s.pending} / ${s.errors}`} />
        </div>
        {s.byLanguage.length > 1 && (
          <Table head={["Language", "Calls", "Task success", "WER", "p95 latency"]}>
            {s.byLanguage.map((l) => (
              <tr key={l.language}>
                <Td>{l.language}</Td>
                <Td className="tabular-nums">{l.calls}</Td>
                <Td className="tabular-nums">{pct(l.successRate)}</Td>
                <Td className="tabular-nums">{werPct(l.wer)}</Td>
                <Td className="tabular-nums">{ms(l.p95LatencyMs)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </section>
      <section className="space-y-4">
        <h2 className="text-xl font-semibold">Calls</h2>
        {(calls?.calls ?? []).map((c) => (
          <CallCard key={c.id} call={c} diff={byScenario.get(c.scenarioId)} />
        ))}
      </section>
    </div>
  );
}
