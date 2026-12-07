import { Router, type RequestHandler } from "express";
import { IdParams, PageQuery } from "../../lib/params.js";
import { diffRuns, gate, summarize } from "../scoring/report.js";
import type { Run, RunRepository } from "./repository.js";
import { GateQuery, NewRun, RunListQuery } from "./schemas.js";
import type { RunService } from "./service.js";

export interface RunRouteDeps {
  repo: RunRepository;
  service: RunService;
  authenticate: RequestHandler;
  idempotency: RequestHandler;
  /** Per-key limit on starting runs, since every call hits the agent under test and paid speech APIs. */
  runLimit: RequestHandler;
}

/** Regression runs: summary, transcripts, diff against a baseline run, and the CI gate. */
export function runRoutes(deps: RunRouteDeps): Router {
  const { repo } = deps;
  const router = Router();

  const load = async (owner: number, rawId: unknown): Promise<Run | undefined> => {
    const params = IdParams.safeParse({ id: rawId });
    return params.success ? repo.get(owner, params.data.id) : undefined;
  };
  const diffFor = async (run: Run, calls: Awaited<ReturnType<RunRepository["calls"]>>) =>
    run.baselineRunId === null ? null : diffRuns(await repo.calls(run.baselineRunId), calls);

  router.post("/v1/runs", deps.authenticate, deps.runLimit, deps.idempotency, async (req, res) => {
    const started = await deps.service.start(res.locals.apiKeyId!, NewRun.parse(req.body));
    if ("error" in started) return void res.status(400).json({ error: started.error });
    res.status(202).json({ ...started, status: "queued" });
  });

  router.get("/v1/runs", deps.authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    res.json({ ...page, runs: await repo.list(res.locals.apiKeyId!, page, RunListQuery.parse(req.query).agentId) });
  });

  router.get("/v1/runs/:id", deps.authenticate, async (req, res) => {
    const run = await load(res.locals.apiKeyId!, req.params.id);
    if (!run) return void res.status(404).json({ error: "Not found" });
    res.json({ ...run, summary: summarize(await repo.calls(run.id)) });
  });

  router.get("/v1/runs/:id/calls", deps.authenticate, async (req, res) => {
    const run = await load(res.locals.apiKeyId!, req.params.id);
    if (!run) return void res.status(404).json({ error: "Not found" });
    const page = PageQuery.parse(req.query);
    res.json({ ...page, calls: await repo.calls(run.id, page) });
  });

  router.get("/v1/runs/:id/diff", deps.authenticate, async (req, res) => {
    const run = await load(res.locals.apiKeyId!, req.params.id);
    if (!run) return void res.status(404).json({ error: "Not found" });
    if (run.baselineRunId === null) return void res.status(400).json({ error: "This run has no baseline to diff against" });
    res.json({ runId: run.id, baselineRunId: run.baselineRunId, scenarios: await diffFor(run, await repo.calls(run.id)) });
  });

  // Always 200 once the run exists: CI reads `status` (pending, pass or fail) and the reasons.
  router.get("/v1/runs/:id/gate", deps.authenticate, async (req, res) => {
    const run = await load(res.locals.apiKeyId!, req.params.id);
    if (!run) return void res.status(404).json({ error: "Not found" });
    const calls = await repo.calls(run.id);
    res.json({ runId: run.id, ...gate(summarize(calls), await diffFor(run, calls), GateQuery.parse(req.query)) });
  });

  return router;
}
