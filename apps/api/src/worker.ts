import { createServer } from "node:http";
import pino from "pino";
import { loadConfig } from "./config.js";
import { initErrorTracking } from "./lib/errors.js";
import { closeServer, installShutdown } from "./lib/lifecycle.js";
import { createMetrics } from "./lib/metrics.js";
import { migrate } from "./lib/migrate.js";
import { createPool } from "./lib/pool.js";
import { postTurn } from "./modules/agents/endpoint.js";
import { ClaudeLlm, noLlm } from "./modules/llm/claude.js";
import { RunRepository } from "./modules/runs/repository.js";
import { processCall } from "./modules/runs/worker.js";
import { MAX_TURNS } from "./modules/scenarios/schemas.js";
import { noSpeech, SarvamSpeech } from "./modules/speech/sarvam.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
initErrorTracking({ dsn: config.SENTRY_DSN, environment: config.APP_ENV, release: config.GIT_SHA });
const pool = createPool(
  { ...config, DB_POOL_MAX: Math.min(config.DB_POOL_MAX, config.WORKER_CONCURRENCY + 2) },
  log,
  "voice-agent-qa-worker",
);
await migrate(pool);
const metrics = createMetrics();
const runs = new RunRepository(pool);
const llm = config.ANTHROPIC_API_KEY ? new ClaudeLlm(config.ANTHROPIC_API_KEY, config.JUDGE_MODEL, config.LLM_TIMEOUT_MS) : noLlm;
if (!llm.enabled) log.warn("ANTHROPIC_API_KEY is not set: call goals are not judged, only rule checks run");
const speech = config.SARVAM_API_KEY
  ? new SarvamSpeech({
      apiKey: config.SARVAM_API_KEY,
      baseUrl: config.SARVAM_BASE_URL,
      ttsModel: config.TTS_MODEL,
      speaker: config.TTS_SPEAKER,
      sttModel: config.STT_MODEL,
      timeoutMs: config.SPEECH_TIMEOUT_MS,
    })
  : noSpeech;
if (!speech.enabled) log.warn("SARVAM_API_KEY is not set: only text-mode agents can be called");
const deps = {
  repo: runs,
  postTurn,
  speech,
  llm,
  metrics,
  log,
  maxAttempts: config.JOB_MAX_ATTEMPTS,
  agent: { allowInsecure: config.ALLOW_INSECURE_AGENT_URLS, timeoutMs: config.AGENT_TIMEOUT_MS },
};
// A lease outlives the slowest call: every turn's TTS, agent and STT at their timeouts, plus the judge with the SDK's 2 retries.
const leaseMs = MAX_TURNS * (2 * config.SPEECH_TIMEOUT_MS + config.AGENT_TIMEOUT_MS) + config.LLM_TIMEOUT_MS * 3 + 30_000;

let lastLoop = Date.now();
const stop = new AbortController();

const health = createServer((req, res) => {
  void (async () => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": metrics.registry.contentType }).end(await metrics.registry.metrics());
      return;
    }
    if (req.url !== "/healthz") return void res.writeHead(404).end();
    // Unhealthy if the loop has not polled for a minute (or 20 poll intervals, if longer).
    const stalled = Date.now() - lastLoop > Math.max(60_000, config.POLL_INTERVAL_MS * 20);
    res.writeHead(stalled ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify({ status: stalled ? "stalled" : "ok" }));
  })();
});
health.listen(config.WORKER_PORT, config.HOST);

const inFlight = new Set<Promise<void>>();
let loopDone: Promise<void> = Promise.resolve();
installShutdown(log, config.SHUTDOWN_TIMEOUT_MS, [
  // Stop claiming, let in-flight jobs finish and record their results, then release resources.
  // Jobs cut off by the deadline keep their lease and are picked up again once it expires.
  async () => {
    stop.abort();
    await loopDone;
    await Promise.allSettled(inFlight);
  },
  () => closeServer(health),
  () => pool.end(),
]);

function start(p: Promise<void>, what: object) {
  const tracked = p
    .catch((err: unknown) => log.error({ err, ...what }, "job failed to record; it will be retried after its lease"))
    .finally(() => {
      inFlight.delete(tracked);
      wake(); // a slot is free: claim the next job now rather than at the next poll
    });
  inFlight.add(tracked);
}

let wake = () => {};
let lastBacklog = 0;

async function tick() {
  const free = config.WORKER_CONCURRENCY - inFlight.size;
  const items = free > 0 ? await runs.claim(free, leaseMs) : [];
  for (const item of items) start(processCall(item, deps), { callId: item.id });
  // Counting the queues is the costly part of a tick, so it runs once per poll interval, not once per claim.
  if (Date.now() - lastBacklog >= config.POLL_INTERVAL_MS) {
    lastBacklog = Date.now();
    metrics.queueBacklog.set({ queue: "calls" }, await runs.backlog());
  }
  return items.length;
}

async function loop() {
  while (!stop.signal.aborted) {
    let claimed = 0;
    try {
      claimed = await tick();
    } catch (err) {
      log.error({ err }, "worker tick failed");
    }
    lastLoop = Date.now();
    metrics.workerLastLoop.set(lastLoop / 1000);
    // Poll again straight away while there is work and spare capacity.
    if (claimed > 0 && inFlight.size < config.WORKER_CONCURRENCY) continue;
    // Sleep until the poll interval passes, a job finishes, or shutdown starts.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop.signal.removeEventListener("abort", done);
        wake = () => {};
        resolve();
      };
      const timer = setTimeout(done, config.POLL_INTERVAL_MS);
      stop.signal.addEventListener("abort", done);
      wake = done;
    });
  }
}

loopDone = loop();
await loopDone;
