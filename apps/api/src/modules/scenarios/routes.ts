import { Router, type RequestHandler } from "express";
import { IdParams, isUniqueViolation, PageQuery } from "../../lib/params.js";
import type { ScenarioRepository } from "./repository.js";
import { NewScenario, ScenarioQuery } from "./schemas.js";

/** Scripted caller scenarios: the scenario builder's API. */
export function scenarioRoutes(deps: { repo: ScenarioRepository; authenticate: RequestHandler; idempotency: RequestHandler }): Router {
  const router = Router();

  router.post("/v1/scenarios", deps.authenticate, deps.idempotency, async (req, res) => {
    try {
      res.status(201).json(await deps.repo.create(res.locals.apiKeyId!, NewScenario.parse(req.body)));
    } catch (err) {
      if (isUniqueViolation(err)) return void res.status(409).json({ error: "A scenario with this name already exists" });
      throw err;
    }
  });

  router.get("/v1/scenarios", deps.authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    const { language } = ScenarioQuery.parse(req.query);
    res.json({ ...page, scenarios: await deps.repo.list(res.locals.apiKeyId!, page, language) });
  });

  router.get("/v1/scenarios/:id", deps.authenticate, async (req, res) => {
    const params = IdParams.safeParse(req.params);
    const scenario = params.success ? await deps.repo.get(res.locals.apiKeyId!, params.data.id) : undefined;
    if (!scenario) return void res.status(404).json({ error: "Not found" });
    res.json(scenario);
  });

  return router;
}
