import Link from "next/link";
import { z } from "zod";
import { AgentSchema, apiGet, configured, RunListSchema } from "@/lib/api";
import { pct, when } from "@/lib/format";
import { AgentForm, RunForm } from "./forms";
import { Badge, Empty, Table, Td } from "./ui";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  if (!configured())
    return <p className="text-zinc-600">Set WEB_API_KEY to the team&apos;s API key (node dist/keys.js) and restart the web app.</p>;
  const [agentData, runData] = await Promise.all([
    apiGet("/v1/agents?limit=100", z.object({ agents: z.array(AgentSchema) })),
    apiGet("/v1/runs?limit=50", RunListSchema),
  ]);
  const agents = agentData?.agents ?? [];
  const runs = runData?.runs ?? [];
  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Runs</h1>
        <p className="max-w-2xl text-zinc-600 dark:text-zinc-400">
          A run calls your voice agent once per scenario with a simulated Indic-language caller, then scores task success, the agent&apos;s
          ASR word error rate and turn latency, and diffs it against a baseline run.
        </p>
      </section>
      <Table
        head={["Run", "Agent", "Label", "Calls", "Task success", "Status", "Started (UTC)"]}
        empty={runs.length ? undefined : <Empty cols={7}>No runs yet. Create an agent and a scenario, then start a run.</Empty>}
      >
        {runs.map((r) => (
          <tr key={r.id}>
            <Td>
              <Link href={`/runs/${r.id}`} className="font-medium underline-offset-4 hover:underline">
                #{r.id}
              </Link>
            </Td>
            <Td>{r.agentName}</Td>
            <Td>{r.label || "—"}</Td>
            <Td className="tabular-nums">{r.calls}</Td>
            <Td className="tabular-nums">{pct(r.successRate)}</Td>
            <Td>
              <Badge tone={r.status === "done" ? "neutral" : "good"}>{r.status === "done" ? "done" : "running"}</Badge>
            </Td>
            <Td className="tabular-nums">{when(r.createdAt)}</Td>
          </tr>
        ))}
      </Table>
      <RunForm agents={agents} runs={runs.filter((r) => r.status === "done")} />
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Agents</h2>
        <Table head={["Agent", "Mode", "Endpoint"]} empty={agents.length ? undefined : <Empty cols={3}>No agents yet.</Empty>}>
          {agents.map((a) => (
            <tr key={a.id}>
              <Td className="font-medium">{a.name}</Td>
              <Td>{a.mode}</Td>
              <Td className="font-mono text-xs break-all">{a.url}</Td>
            </tr>
          ))}
        </Table>
        <AgentForm />
      </section>
    </div>
  );
}
