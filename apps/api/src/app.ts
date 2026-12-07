import express from "express";
import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { AgentRepository } from "./modules/agents/repository.js";
import { agentRoutes } from "./modules/agents/routes.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { healthRoutes } from "./modules/health/routes.js";
import { RunRepository } from "./modules/runs/repository.js";
import { runRoutes } from "./modules/runs/routes.js";
import { RunService } from "./modules/runs/service.js";
import { ScenarioRepository } from "./modules/scenarios/repository.js";
import { scenarioRoutes } from "./modules/scenarios/routes.js";

export interface AppDeps {
  config: Pick<
    Config,
    | "LOG_LEVEL"
    | "RATE_LIMIT_PER_MINUTE"
    | "RUN_RATE_LIMIT_PER_MINUTE"
    | "TRUST_PROXY"
    | "CORS_ORIGINS"
    | "MAX_SCENARIOS_PER_RUN"
    | "ALLOW_INSECURE_AGENT_URLS"
  >;
  pool: pg.Pool;
  /** True when a Sarvam key is set, so audio-mode agents can be run. */
  speechEnabled: boolean;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

/** Composition root: wires modules together. HTTP lives in routes, logic in services, SQL in repositories. */
export function buildApp({ config, pool, speechEnabled, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  const idem = idempotency(pool);
  const agents = new AgentRepository(pool);
  const scenarios = new ScenarioRepository(pool);
  const runs = new RunRepository(pool);

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use(express.json({ limit: "256kb" }));
  // The signing secret is shown once: an idempotent replay of an agent create must not store or return it.
  app.use(
    agentRoutes({
      repo: agents,
      authenticate,
      idempotency: idempotency(pool, { omit: ["signingSecret"] }),
      allowInsecureUrls: config.ALLOW_INSECURE_AGENT_URLS,
    }),
  );
  app.use(scenarioRoutes({ repo: scenarios, authenticate, idempotency: idem }));
  app.use(
    runRoutes({
      repo: runs,
      service: new RunService(agents, scenarios, runs, { speechEnabled, maxScenarios: config.MAX_SCENARIOS_PER_RUN }),
      authenticate,
      idempotency: idem,
      runLimit: perMinute(config.RUN_RATE_LIMIT_PER_MINUTE, (_req, res) => `key:${res.locals.apiKeyId}`),
    }),
  );
  return finish(app);
}
