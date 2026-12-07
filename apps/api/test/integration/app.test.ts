import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type AppDeps } from "../../src/app.js";
import { mockAgent } from "../../src/dev/mock-agent.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { postTurn } from "../../src/modules/agents/endpoint.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { LlmError, noLlm, type Llm } from "../../src/modules/llm/claude.js";
import { RunRepository } from "../../src/modules/runs/repository.js";
import { processCall, type CallWorkerDeps } from "../../src/modules/runs/worker.js";
import { SpeechError, type Speech } from "../../src/modules/speech/sarvam.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `voiceqa_test_${process.pid}_${Date.now()}`;
const silent = { error() {} };
const config: AppDeps["config"] = {
  LOG_LEVEL: "silent",
  RATE_LIMIT_PER_MINUTE: 1000,
  RUN_RATE_LIMIT_PER_MINUTE: 1000,
  TRUST_PROXY: false,
  CORS_ORIGINS: [],
  MAX_SCENARIOS_PER_RUN: 50,
  ALLOW_INSECURE_AGENT_URLS: true,
};

const SCENARIOS = [
  {
    name: "hi-balance",
    language: "hi-IN",
    persona: "Retail customer calling from a noisy market",
    goal: "The agent tells the caller their balance",
    turns: [
      { say: "नमस्ते, मेरा बैलेंस बताइए", expectAny: ["बैलेंस"], expectNone: ["sorry"] },
      { say: "धन्यवाद", expectAny: ["धन्यवाद"] },
    ],
  },
  {
    name: "hi-block-card",
    language: "hi-IN",
    turns: [{ say: "मेरा डेबिट कार्ड खो गया है कृपया उसे तुरंत ब्लॉक कर दीजिए", expectAny: ["ब्लॉक कर दिया"] }],
  },
  {
    name: "ta-balance",
    language: "ta-IN",
    goal: "The agent tells the caller their balance in Tamil",
    turns: [{ say: "என் கணக்கு இருப்பு என்ன", expectAny: ["இருப்பு"], expectNone: ["sorry", "english"] }],
  },
];

describe.skipIf(!adminUrl)("voice agent QA: API, simulated calls, diff and gate (Postgres)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let runs: RunRepository;
  let key: string;
  let otherKey: string;
  let bot: Server;
  let botUrl = "";
  let custom: Server;
  let customUrl = "";
  const customSeen: unknown[] = [];
  let customMode: "ok" | "down" | "garbage" = "ok";
  const judged: string[] = [];
  let judgeDown = false;
  // Stand-in for Claude: passes the goal when every agent reply is in the caller's script.
  const llm: Llm = {
    enabled: true,
    judgeGoal(c) {
      judged.push(c.goal);
      if (judgeDown) return Promise.reject(new LlmError("model rate limited", true));
      const latin = c.turns.some((t) => /[a-z]/i.test(t.reply));
      return Promise.resolve({ pass: !latin, reason: latin ? "answered in English" : "gave the balance" });
    },
  };
  // Stand-in for Sarvam: "audio" is the text in base64, so STT is a decode.
  const speech: Speech = {
    enabled: true,
    tts: (text) => Promise.resolve(Buffer.from(`AUDIO:${text}`).toString("base64")),
    stt: (b64) => Promise.resolve(Buffer.from(b64, "base64").toString("utf8")),
  };

  const auth = (k: string) => ({ authorization: `Bearer ${k}` });
  const post = (url: string, payload: object, k = key, headers: Record<string, string> = {}, a = app) =>
    inject(a, { method: "POST", url, headers: { ...auth(k), ...headers }, payload });
  const get = (url: string, k = key) => inject(app, { url, headers: auth(k) });
  const deps = (over: Partial<CallWorkerDeps> = {}): CallWorkerDeps => ({
    repo: runs,
    postTurn,
    speech,
    llm,
    metrics: createMetrics(),
    log: silent,
    maxAttempts: 3,
    agent: { allowInsecure: true, timeoutMs: 2_000 },
    random: () => 0,
    ...over,
  });
  /** Runs the worker in-process until the queue is empty. */
  const drain = async (d = deps()) => {
    for (let i = 0; i < 50; i++) {
      const calls = await runs.claim(10, 60_000);
      if (!calls.length) return;
      await Promise.all(calls.map((c) => processCall(c, d)));
    }
    throw new Error("queue did not drain");
  };
  let seq = 0;
  const createAgent = async (url: string, mode = "text", k = key) => {
    const res = await post("/v1/agents", { name: `bot-${++seq}`, url, mode }, k);
    expect(res.statusCode).toBe(201);
    return Number(res.json().id);
  };
  const createScenarios = async (k = key) => {
    const ids: number[] = [];
    for (const s of SCENARIOS) {
      const res = await post("/v1/scenarios", { ...s, name: `${s.name}-${++seq}` }, k);
      expect(res.statusCode).toBe(201);
      ids.push(Number(res.json().id));
    }
    return ids;
  };
  const startRun = async (body: object, k = key) => {
    const res = await post("/v1/runs", body, k);
    expect(res.statusCode).toBe(202);
    return Number(res.json().id);
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    // DROP DATABASE ... WITH (FORCE) in afterAll kills any backend still open; don't let that crash the run.
    for (const p of [admin, pool]) p.on("error", () => {});
    expect(await migrate(pool)).toEqual(["001_init.sql", "002_idempotency.sql"]);
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("test");
    otherKey = await keys.create("other");
    runs = new RunRepository(pool);
    app = buildApp({ config, pool, speechEnabled: true });
    bot = mockAgent(0);
    await new Promise<void>((r) => bot.listen(0, "127.0.0.1", r));
    botUrl = `http://127.0.0.1:${(bot.address() as AddressInfo).port}`;
    // An audio agent: hears the caller via its own "ASR" (the decoded audio) and replies with speech.
    custom = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        const turn = JSON.parse(body) as { audio?: { base64: string } };
        customSeen.push(turn);
        if (customMode === "down") return void res.writeHead(503).end();
        if (customMode === "garbage") return void res.end(JSON.stringify({ text: 42 }));
        const heard = Buffer.from(turn.audio?.base64 ?? "", "base64")
          .toString("utf8")
          .replace("AUDIO:", "");
        const said = heard.includes("बैलेंस") ? "आपका बैलेंस पाँच हज़ार है" : "धन्यवाद";
        res.end(JSON.stringify({ heard, audio: { base64: Buffer.from(said).toString("base64") } }));
      });
    });
    await new Promise<void>((r) => custom.listen(0, "127.0.0.1", r));
    customUrl = `http://127.0.0.1:${(custom.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => (bot ? bot.close(() => r()) : r()));
    await new Promise<void>((r) => (custom ? custom.close(() => r()) : r()));
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  it("requires a valid key and scopes agents, scenarios and runs to it", async () => {
    expect((await inject(app, "/v1/agents")).statusCode).toBe(401);
    expect((await get("/v1/agents", "vqa_wrong")).statusCode).toBe(401);
    const agent = await createAgent(`${botUrl}/`);
    const [scenario] = await createScenarios();
    expect((await get(`/v1/agents/${agent}`, otherKey)).statusCode).toBe(404);
    expect((await get(`/v1/scenarios/${scenario}`, otherKey)).statusCode).toBe(404);
    expect((await post("/v1/runs", { agentId: agent }, otherKey)).json()).toEqual({ error: "agentId not found" });
    const mine = await createAgent(`${botUrl}/`, "text", otherKey);
    expect((await post("/v1/runs", { agentId: mine, scenarioIds: [scenario] }, otherKey)).json()).toEqual({
      error: "scenarioIds name scenarios that are not yours",
    });
    const run = await startRun({ agentId: agent, scenarioIds: [scenario] });
    for (const path of ["", "/calls", "/gate"]) expect((await get(`/v1/runs/${run}${path}`, otherKey)).statusCode).toBe(404);
    expect((await get("/v1/agents/abc")).statusCode).toBe(404);
    await drain();
  });

  it("checks agent URLs for SSRF, shows the signing secret once and dedupes names", async () => {
    const strict = buildApp({ config: { ...config, ALLOW_INSECURE_AGENT_URLS: false }, pool, speechEnabled: false });
    for (const url of ["http://example.com/bot", "https://127.0.0.1/bot", "https://169.254.169.254/latest", "https://u:p@example.com"]) {
      const res = await post("/v1/agents", { name: `x-${++seq}`, url }, key, {}, strict);
      expect(res.statusCode).toBe(400);
    }
    const body = { name: `secret-${++seq}`, url: `${botUrl}/` };
    const first = await post("/v1/agents", body, key, { "idempotency-key": "agent-create-1" });
    expect(first.json().signingSecret).toMatch(/^vqs_/);
    const replay = await post("/v1/agents", body, key, { "idempotency-key": "agent-create-1" });
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.json().id).toBe(first.json().id);
    expect(replay.json().signingSecret).toBeUndefined();
    expect((await get(`/v1/agents/${first.json().id}`)).json().signingSecret).toBeUndefined();
    expect((await post("/v1/agents", body)).statusCode).toBe(409);
  });

  it("validates scenarios with field-level errors and filters them by language", async () => {
    const bad = await post("/v1/scenarios", { name: "x", language: "fr-FR", turns: [] });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().issues.fieldErrors).sort()).toEqual(["language", "turns"]);
    await createScenarios();
    const tamil = (await get("/v1/scenarios?language=ta-IN&limit=100")).json().scenarios as { language: string }[];
    expect(tamil.length).toBeGreaterThan(0);
    expect(tamil.every((s) => s.language === "ta-IN")).toBe(true);
  });

  it("runs a regression suite, diffs it against the baseline and gates the release", async () => {
    const good = await createAgent(`${botUrl}/`);
    const broken = await createAgent(`${botUrl}/broken`);
    const scenarioIds = await createScenarios();
    judged.length = 0;

    const baseline = await startRun({ agentId: good, label: "v1", scenarioIds });
    expect((await get(`/v1/runs/${baseline}/gate`)).json()).toMatchObject({ status: "pending" });
    await drain();
    const base = (await get(`/v1/runs/${baseline}`)).json();
    expect(base).toMatchObject({ status: "done", label: "v1", mode: "text" });
    expect(base.summary).toMatchObject({ calls: 3, pending: 0, succeeded: 3, successRate: 1, errors: 0, unjudged: 0 });
    // The mock's ASR drops the last word of the 12-word block-card line: 1 error in 21 reference words.
    expect(base.summary.wer).toBeCloseTo(1 / 21);
    expect(base.summary.byLanguage.map((l: { language: string }) => l.language)).toEqual(["hi-IN", "ta-IN"]);
    expect(judged).toHaveLength(2); // only scenarios with a goal are judged
    expect((await get(`/v1/runs/${baseline}/gate`)).json()).toEqual({ runId: baseline, status: "pass", reasons: [] });

    const calls = (await get(`/v1/runs/${baseline}/calls`)).json().calls as {
      scenarioId: number;
      turns: { reply: string; checks: unknown[] }[];
    }[];
    expect(calls[0]!.turns).toHaveLength(2);
    expect(calls[0]!.turns[0]!.reply).toContain("बैलेंस");

    const candidate = await startRun({ agentId: broken, label: "v2", baselineRunId: baseline, scenarioIds });
    await drain();
    const diff = (await get(`/v1/runs/${candidate}/diff`)).json().scenarios as { scenarioName: string; change: string }[];
    expect(diff.map((d) => d.change)).toEqual(["same", "same", "regressed"]);
    const g = (await get(`/v1/runs/${candidate}/gate?minSuccessRate=0.6`)).json();
    expect(g.status).toBe("fail");
    expect(g.reasons).toEqual([expect.stringMatching(/^1 scenarios regressed: ta-balance/)]);
    const ta = (
      (await get(`/v1/runs/${candidate}/calls`)).json().calls as {
        language: string;
        judge: unknown;
        turns: { checks: { id: string; pass: boolean }[] }[];
      }[]
    ).find((c) => c.language === "ta-IN")!;
    expect(ta.judge).toEqual({ pass: false, reason: "answered in English" });
    expect(ta.turns[0]!.checks.filter((c) => !c.pass).map((c) => c.id)).toEqual(["expect_any", "expect_none"]);
    expect((await get(`/v1/runs/${baseline}/diff`)).statusCode).toBe(400);

    const list = (await get(`/v1/runs?agentId=${broken}`)).json().runs as { id: number; successRate: number }[];
    expect(list.map((r) => r.id)).toEqual([candidate]);
    expect(list[0]!.successRate).toBeCloseTo(2 / 3);
  });

  it("calls an audio agent with Sarvam TTS, transcribes its spoken reply and scores its ASR", async () => {
    const agent = await createAgent(customUrl, "audio");
    const offline = buildApp({ config, pool, speechEnabled: false });
    expect((await post("/v1/runs", { agentId: agent }, key, {}, offline)).json()).toEqual({
      error: "Audio agents need SARVAM_API_KEY; use a text-mode agent instead",
    });
    const [hi] = await createScenarios();
    customMode = "ok";
    customSeen.length = 0;
    const run = await startRun({ agentId: agent, scenarioIds: [hi] });
    await drain();
    expect(customSeen[0]).toMatchObject({ language: "hi-IN", turn: 0, audio: { format: "wav" } });
    expect(customSeen[0]).not.toHaveProperty("text");
    const call = (await get(`/v1/runs/${run}/calls`)).json().calls[0];
    expect(call).toMatchObject({ success: true, wordErrors: 0, refWords: 5 });
    expect(call.turns[0].reply).toBe("आपका बैलेंस पाँच हज़ार है");
  });

  it("retries a down agent with backoff, then fails the call with the reason and keeps the run closable", async () => {
    const agent = await createAgent(customUrl, "audio");
    const [hi] = await createScenarios();
    customMode = "down";
    const run = await startRun({ agentId: agent, scenarioIds: [hi] });
    for (let attempt = 1; attempt <= 3; attempt++) {
      await pool.query("UPDATE calls SET run_after = now() WHERE run_id = $1", [run]);
      const claimed = await runs.claim(10, 60_000);
      expect(claimed.map((c) => c.attempts)).toEqual([attempt]);
      await processCall(claimed[0]!, deps());
    }
    const call = (await get(`/v1/runs/${run}/calls`)).json().calls[0];
    expect(call).toMatchObject({ status: "failed", success: false, error: "agent (turn 1): agent returned 503" });
    expect((await get(`/v1/runs/${run}`)).json()).toMatchObject({ status: "done", summary: { errors: 1, successRate: 0 } });

    customMode = "garbage";
    const run2 = await startRun({ agentId: agent, scenarioIds: [hi] });
    await drain();
    expect((await get(`/v1/runs/${run2}/calls`)).json().calls[0].error).toMatch(/does not match the turn contract/);
    customMode = "ok";
  });

  it("degrades without speech or judge keys, and retries a rate-limited judge", async () => {
    const agent = await createAgent(`${botUrl}/`);
    const [hi] = await createScenarios();
    const run = await startRun({ agentId: agent, scenarioIds: [hi] });
    await drain(deps({ llm: noLlm }));
    const call = (await get(`/v1/runs/${run}/calls`)).json().calls[0];
    expect(call).toMatchObject({ success: true, judge: { pass: null } });
    expect((await get(`/v1/runs/${run}/gate?requireJudge=true`)).json().reasons).toEqual(["1 call goals were not judged"]);

    judgeDown = true;
    const run2 = await startRun({ agentId: agent, scenarioIds: [hi] });
    const [first] = await runs.claim(10, 60_000);
    await processCall(first!, deps());
    expect((await get(`/v1/runs/${run2}/calls`)).json().calls[0]).toMatchObject({
      status: "queued",
      error: expect.stringMatching(/^judge/),
    });
    judgeDown = false;
    await pool.query("UPDATE calls SET run_after = now() WHERE run_id = $1", [run2]);
    await drain();
    expect((await get(`/v1/runs/${run2}`)).json().summary.succeeded).toBe(1);

    const speechless = deps({
      speech: { ...speech, tts: () => Promise.reject(new SpeechError("Sarvam /text-to-speech returned 403", false)) },
    });
    const audio = await createAgent(customUrl, "audio");
    const run3 = await startRun({ agentId: audio, scenarioIds: [hi] });
    await drain(speechless);
    expect((await get(`/v1/runs/${run3}/calls`)).json().calls[0].error).toBe("tts (turn 1): Sarvam /text-to-speech returned 403");
  });

  it("lets concurrent workers claim disjoint calls, reclaims a dead worker's call and closes the run once", async () => {
    const agent = await createAgent(`${botUrl}/`);
    const scenarioIds = await createScenarios();
    const run = await startRun({ agentId: agent, scenarioIds });
    const [a, b] = await Promise.all([runs.claim(2, 60_000), runs.claim(2, 60_000)]);
    const all = [...a, ...b];
    expect(new Set(all.map((c) => c.id)).size).toBe(3);
    const dead = all[0]!;
    await pool.query("UPDATE calls SET locked_until = now() - interval '1 second' WHERE id = $1", [dead.id]);
    await Promise.all(all.filter((c) => c !== dead).map((c) => processCall(c, deps())));
    const again = await runs.claim(10, 60_000);
    expect(again.map((c) => [c.id, c.attempts])).toEqual([[dead.id, 2]]);
    await processCall(again[0]!, deps());
    // The stale first attempt finishing late must not overwrite the result.
    await processCall(dead, deps());
    const { rows } = await pool.query<{ status: string }>("SELECT status FROM runs WHERE id = $1", [run]);
    expect(rows[0]!.status).toBe("done");
  });

  it("refuses bad run requests, replays idempotent creates and limits how fast a key can start runs", async () => {
    const agent = await createAgent(`${botUrl}/`);
    const [hi] = await createScenarios();
    expect((await post("/v1/runs", { agentId: agent, scenarioIds: [hi, hi] })).statusCode).toBe(400);
    const busy = await startRun({ agentId: agent, scenarioIds: [hi] });
    expect((await post("/v1/runs", { agentId: agent, baselineRunId: busy })).json()).toEqual({
      error: "the baseline run has not finished",
    });
    const tooMany = buildApp({ config: { ...config, MAX_SCENARIOS_PER_RUN: 1 }, pool, speechEnabled: true });
    expect((await post("/v1/runs", { agentId: agent }, key, {}, tooMany)).json()).toEqual({ error: "a run can call at most 1 scenarios" });

    const body = { agentId: agent, scenarioIds: [hi] };
    const first = await post("/v1/runs", body, key, { "idempotency-key": "run-create-1" });
    const again = await post("/v1/runs", body, key, { "idempotency-key": "run-create-1" });
    expect(again.json().id).toBe(first.json().id);
    expect((await post("/v1/runs", { ...body, label: "x" }, key, { "idempotency-key": "run-create-1" })).statusCode).toBe(422);

    const strict = buildApp({ config: { ...config, RUN_RATE_LIMIT_PER_MINUTE: 2 }, pool, speechEnabled: true });
    const start = () => post("/v1/runs", body, key, {}, strict);
    expect((await start()).statusCode).toBe(202);
    expect((await start()).statusCode).toBe(202);
    expect((await start()).statusCode).toBe(429);
    await drain();
  });

  it("serves health, readiness and metrics, and fails readiness while draining", async () => {
    expect((await inject(app, "/healthz")).statusCode).toBe(200);
    expect((await inject(app, "/readyz")).statusCode).toBe(200);
    expect((await inject(app, "/metrics")).body).toContain("http_request_duration_seconds");
    const draining = buildApp({ config, pool, speechEnabled: true, isShuttingDown: () => true });
    expect((await inject(draining, "/readyz")).statusCode).toBe(503);
    expect((await inject(app, "/nope")).statusCode).toBe(404);
  });
});
