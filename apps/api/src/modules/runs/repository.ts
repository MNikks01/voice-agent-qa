import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import { transaction } from "../../lib/tx.js";
import type { JudgeVerdict, TurnResult } from "../scoring/checks.js";
import type { CallView } from "../scoring/report.js";
import { Turn } from "../scenarios/schemas.js";

interface RunRow {
  id: string;
  agent_id: string;
  agent_name: string;
  mode: "text" | "audio";
  label: string;
  baseline_run_id: string | null;
  status: "queued" | "done";
  created_at: Date;
  finished_at: Date | null;
}
interface ListRow extends RunRow {
  calls: number;
  finished: number;
  succeeded: number;
}
interface CallRow {
  id: string;
  scenario_id: string;
  scenario_name: string;
  language: string;
  status: CallView["status"];
  turns: TurnResult[] | null;
  word_errors: number | null;
  ref_words: number | null;
  p95_latency_ms: number | null;
  success: boolean | null;
  judge: JudgeVerdict | null;
  error: string | null;
}
interface ClaimRow {
  id: string;
  run_id: string;
  attempts: number;
  language: string;
  persona: string;
  goal: string;
  turns: unknown;
  max_latency_ms: number;
  url: string;
  mode: "text" | "audio";
  signing_secret: string;
}

const RUN_COLUMNS = "r.id, r.agent_id, a.name AS agent_name, a.mode, r.label, r.baseline_run_id, r.status, r.created_at, r.finished_at";

const toRun = (r: RunRow) => ({
  id: Number(r.id),
  agentId: Number(r.agent_id),
  agentName: r.agent_name,
  mode: r.mode,
  label: r.label,
  baselineRunId: r.baseline_run_id === null ? null : Number(r.baseline_run_id),
  status: r.status,
  createdAt: r.created_at.toISOString(),
  finishedAt: r.finished_at?.toISOString() ?? null,
});
export type Run = ReturnType<typeof toRun>;

const toCall = (r: CallRow): CallView & { id: number } => ({
  id: Number(r.id),
  scenarioId: Number(r.scenario_id),
  scenarioName: r.scenario_name,
  language: r.language,
  status: r.status,
  turns: r.turns,
  wordErrors: r.word_errors,
  refWords: r.ref_words,
  p95LatencyMs: r.p95_latency_ms,
  success: r.success,
  judge: r.judge,
  error: r.error,
});

export interface ClaimedCall {
  id: number;
  runId: number;
  attempts: number;
  scenario: { language: string; persona: string; goal: string; turns: Turn[]; maxLatencyMs: number };
  agent: { url: string; mode: "text" | "audio"; secret: string };
}

export interface CallResult {
  turns: TurnResult[];
  wordErrors: number | null;
  refWords: number | null;
  p95LatencyMs: number | null;
  success: boolean;
  judge: JudgeVerdict | null;
}

export class RunRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Creates the run and one queued call per scenario, in one transaction. */
  async create(owner: number, run: { agentId: number; label: string; baselineRunId: number | null }, scenarioIds: number[]) {
    return transaction(this.pool, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        "INSERT INTO runs (api_key_id, agent_id, label, baseline_run_id) VALUES ($1, $2, $3, $4) RETURNING id",
        [owner, run.agentId, run.label, run.baselineRunId],
      );
      const id = Number(rows[0]!.id);
      await client.query("INSERT INTO calls (run_id, scenario_id) SELECT $1, unnest($2::bigint[])", [id, scenarioIds]);
      return id;
    });
  }

  async get(owner: number, id: number): Promise<Run | undefined> {
    const { rows } = await this.pool.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM runs r JOIN agents a ON a.id = r.agent_id WHERE r.id = $1 AND r.api_key_id = $2`,
      [id, owner],
    );
    return rows[0] && toRun(rows[0]);
  }

  async list(owner: number, page: PageQuery, agentId?: number) {
    const { rows } = await this.pool.query<ListRow>(
      `SELECT ${RUN_COLUMNS},
         (SELECT count(*)::int FROM calls c WHERE c.run_id = r.id) AS calls,
         (SELECT count(*)::int FROM calls c WHERE c.run_id = r.id AND c.status IN ('done', 'failed')) AS finished,
         (SELECT count(*)::int FROM calls c WHERE c.run_id = r.id AND c.success) AS succeeded
       FROM runs r JOIN agents a ON a.id = r.agent_id
       WHERE r.api_key_id = $1 AND ($2::bigint IS NULL OR r.agent_id = $2) ORDER BY r.id DESC LIMIT $3 OFFSET $4`,
      [owner, agentId ?? null, page.limit, page.offset],
    );
    return rows.map((r) => ({
      ...toRun(r),
      calls: r.calls,
      succeeded: r.succeeded,
      successRate: r.finished ? r.succeeded / r.finished : null,
    }));
  }

  /** A run's calls (bounded by MAX_SCENARIOS_PER_RUN), for summaries, diffs and the transcript view. */
  async calls(runId: number, page: PageQuery = { limit: 10_000, offset: 0 }) {
    const { rows } = await this.pool.query<CallRow>(
      `SELECT c.id, c.scenario_id, s.name AS scenario_name, s.language, c.status, c.turns, c.word_errors, c.ref_words, c.p95_latency_ms,
         c.success, c.judge, c.error
       FROM calls c JOIN scenarios s ON s.id = c.scenario_id WHERE c.run_id = $1 ORDER BY c.scenario_id LIMIT $2 OFFSET $3`,
      [runId, page.limit, page.offset],
    );
    return rows.map(toCall);
  }

  /** Leases due calls, plus any whose lease expired (a worker died); SKIP LOCKED keeps workers from double-claiming. */
  async claim(limit: number, leaseMs: number): Promise<ClaimedCall[]> {
    const { rows } = await this.pool.query<ClaimRow>(
      `WITH due AS (
         SELECT id FROM calls
         WHERE (status = 'queued' AND run_after <= now()) OR (status = 'running' AND locked_until < now())
         ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE calls c SET status = 'running', attempts = c.attempts + 1, locked_until = now() + make_interval(secs => $2::float8 / 1000)
       FROM due, runs r, scenarios s, agents a
       WHERE c.id = due.id AND r.id = c.run_id AND s.id = c.scenario_id AND a.id = r.agent_id
       RETURNING c.id, c.run_id, c.attempts, s.language, s.persona, s.goal, s.turns, s.max_latency_ms, a.url, a.mode, a.signing_secret`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      runId: Number(r.run_id),
      attempts: r.attempts,
      scenario: {
        language: r.language,
        persona: r.persona,
        goal: r.goal,
        turns: Turn.array().parse(r.turns),
        maxLatencyMs: r.max_latency_ms,
      },
      agent: { url: r.url, mode: r.mode, secret: r.signing_secret },
    }));
  }

  async retry(callId: number, delayMs: number, error: string) {
    await this.pool.query(
      `UPDATE calls SET status = 'queued', locked_until = NULL, error = $3, run_after = now() + make_interval(secs => $2::float8 / 1000)
       WHERE id = $1 AND status = 'running'`,
      [callId, delayMs, error],
    );
  }

  async complete(call: ClaimedCall, r: CallResult) {
    await this.finish(call, (client) =>
      client.query(
        `UPDATE calls SET status = 'done', locked_until = NULL, turns = $2, word_errors = $3, ref_words = $4, p95_latency_ms = $5,
           success = $6, judge = $7, error = NULL, finished_at = now()
         WHERE id = $1 AND status = 'running'`,
        [call.id, JSON.stringify(r.turns), r.wordErrors, r.refWords, r.p95LatencyMs, r.success, r.judge && JSON.stringify(r.judge)],
      ),
    );
  }

  /** Ends a call without a full transcript; turns played before the failure are kept for debugging. */
  async fail(call: ClaimedCall, error: string, turns: TurnResult[] | null = null) {
    await this.finish(call, (client) =>
      client.query(
        `UPDATE calls SET status = 'failed', locked_until = NULL, success = false, error = $2, turns = COALESCE($3, turns), finished_at = now()
         WHERE id = $1 AND status = 'running'`,
        [call.id, error, turns && JSON.stringify(turns)],
      ),
    );
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM calls WHERE status IN ('queued', 'running')");
    return rows[0]!.n;
  }

  /**
   * Records a call's final state and closes the run when it was the last one. The run row is locked first so two
   * workers finishing the last two calls at once cannot both miss the other's update.
   */
  private async finish(call: ClaimedCall, update: (client: pg.PoolClient) => Promise<unknown>) {
    await transaction(this.pool, async (client) => {
      await client.query("SELECT 1 FROM runs WHERE id = $1 FOR UPDATE", [call.runId]);
      await update(client);
      await client.query(
        `UPDATE runs SET status = 'done', finished_at = now()
         WHERE id = $1 AND status = 'queued' AND NOT EXISTS (SELECT 1 FROM calls WHERE run_id = $1 AND status IN ('queued', 'running'))`,
        [call.runId],
      );
    });
  }
}
