import { Router, type RequestHandler } from "express";
import { IdParams, isUniqueViolation, PageQuery } from "../../lib/params.js";
import { assertSafeUrl, UnsafeUrlError } from "./endpoint.js";
import type { AgentRepository } from "./repository.js";
import { NewAgent } from "./schemas.js";

export interface AgentRouteDeps {
  repo: AgentRepository;
  authenticate: RequestHandler;
  idempotency: RequestHandler;
  allowInsecureUrls: boolean;
}

/** Voice agents under test. The URL is checked against SSRF at creation and again on every call. */
export function agentRoutes(deps: AgentRouteDeps): Router {
  const router = Router();

  router.post("/v1/agents", deps.authenticate, deps.idempotency, async (req, res) => {
    const body = NewAgent.parse(req.body);
    try {
      await assertSafeUrl(body.url, deps.allowInsecureUrls);
    } catch (err) {
      if (err instanceof UnsafeUrlError) return void res.status(400).json({ error: err.message });
      throw err;
    }
    try {
      res.status(201).json(await deps.repo.create(res.locals.apiKeyId!, body));
    } catch (err) {
      if (isUniqueViolation(err)) return void res.status(409).json({ error: "An agent with this name already exists" });
      throw err;
    }
  });

  router.get("/v1/agents", deps.authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    res.json({ ...page, agents: await deps.repo.list(res.locals.apiKeyId!, page) });
  });

  router.get("/v1/agents/:id", deps.authenticate, async (req, res) => {
    const params = IdParams.safeParse(req.params);
    const agent = params.success ? await deps.repo.get(res.locals.apiKeyId!, params.data.id) : undefined;
    if (!agent) return void res.status(404).json({ error: "Not found" });
    res.json(agent);
  });

  return router;
}
