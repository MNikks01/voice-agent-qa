# Voice Agent QA

Regression QA for voice agents that speak Indian languages. You describe scripted callers in Hindi, Tamil and nine other languages. Every run then calls your agent once per scenario: the caller's lines go out as text or as Sarvam TTS speech, and spoken replies come back through Sarvam STT. Each call is scored for task success (phrase checks per turn plus an LLM judge on the goal), your agent's own ASR word error rate, and turn latency. A new run is diffed against a baseline run, and a gate endpoint fails CI when a scenario regresses.

![voice-agent-qa demo](docs/demo.gif)

## Features

- **Scenario builder:** a scenario is a caller in one language with a persona, a goal and up to 20 turns. Each turn can require one of several phrases in the reply, ban others (an English fallback, "I didn't understand") and override the latency budget. Scenarios are immutable, so old runs keep the script they were scored against.
- **Simulated calls:** one job per scenario on a Postgres queue. The worker plays the turns in order against your agent's HTTPS endpoint, signs every request with HMAC, and times the agent's round trip only (TTS and STT time are excluded). Audio agents get Bulbul TTS audio and may reply with audio, which is transcribed with Saaras STT.
- **Metrics:** task success per call, corpus WER of the agent's ASR (when it reports what it heard), p50 and p95 turn latency, and a per-language breakdown.
- **Regression runs:** with a baseline run, every scenario is marked regressed, fixed, same or new, with WER and p95 latency deltas.
- **CI gate:** `GET /v1/runs/:id/gate` returns `pending`, `pass` or `fail` with reasons. It checks minimum task success, maximum WER, maximum p95 latency, maximum regressions and, optionally, that every goal was judged.

| Endpoint                                                                                  | Auth       | Purpose                                                                                                                       |
| ----------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/agents` (`Idempotency-Key` supported), `GET /v1/agents`, `GET /v1/agents/:id`   | Bearer key | Register an agent endpoint (text or audio); the signing secret is returned once                                               |
| `POST /v1/scenarios` (`Idempotency-Key` supported), `GET /v1/scenarios?language=`, `/:id` | Bearer key | Create and read scenarios (409 on a duplicate name)                                                                           |
| `POST /v1/runs` (`Idempotency-Key` supported)                                             | Bearer key | Run an agent on all, some (`scenarioIds`) or one language's scenarios, optionally vs a baseline (202)                         |
| `GET /v1/runs?agentId=`, `GET /v1/runs/:id`, `GET /v1/runs/:id/calls`                     | Bearer key | Runs with success rates; one run with its summary; per-call transcripts, checks and verdicts                                  |
| `GET /v1/runs/:id/diff`, `GET /v1/runs/:id/gate`                                          | Bearer key | Diff against the baseline; the release gate (`minSuccessRate`, `maxWer`, `maxP95LatencyMs`, `maxRegressions`, `requireJudge`) |
| `GET /healthz`, `/readyz`, `/metrics`                                                     | no         | Liveness, DB readiness, Prometheus (worker: `:9091/healthz`, `:9091/metrics`)                                                 |

Every list takes `limit` (max 100) and `offset`.

**The turn contract** your agent implements. There is one POST per caller turn, and `callId` is new for every attempt, so a retried call starts fresh:

```
POST <agent url>
x-vqa-timestamp: 1765100000
x-vqa-signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>" with the agent's signing secret>
{"callId":"vqa-12-34-1","turn":0,"language":"hi-IN","text":"मेरा बैलेंस बताइए"}              text mode
{"callId":"vqa-12-34-1","turn":0,"language":"hi-IN","audio":{"format":"wav","base64":"…"}}  audio mode

200 {"text":"आपका बैलेंस पाँच हज़ार रुपये है","heard":"मेरा बैलेंस बताइए"}   or   {"audio":{"base64":"…"},"heard":"…"}
```

`heard` is optional: it is your agent's transcript of the caller, and it is what WER is scored on.

A frontend is included because the transcript view and the scenario builder are what a voice-bot team works in during validation. `/` lists runs, starts a run and registers agents; `/runs/:id` shows the gate, per-language stats and every call's turns with their checks; `/scenarios` has the builder. The web app calls the API server-side with one team key (`WEB_API_KEY`) and has no login of its own, so deploy it behind the team's SSO or VPN.

## Run

```bash
cp .env.example .env                          # set POSTGRES_PASSWORD; SARVAM_API_KEY for audio agents, ANTHROPIC_API_KEY for the goal judge
echo ALLOW_INSECURE_AGENT_URLS=true >> .env   # local only: lets agents point at the bundled mock bot
docker compose up -d --build                  # postgres, api on :3000, worker, mock-agent, web on :3001
docker compose exec api node dist/keys.js web # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d web

KEY=vqa_...
H=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
curl "${H[@]}" localhost:3000/v1/agents -d '{"name":"bank-bot","url":"http://mock-agent:4000/"}'
curl "${H[@]}" localhost:3000/v1/scenarios -d '{"name":"hi-balance","language":"hi-IN",
  "goal":"The agent tells the caller their balance",
  "turns":[{"say":"नमस्ते, मेरा बैलेंस बताइए","expectAny":["बैलेंस"],"expectNone":["sorry"]}]}'
curl "${H[@]}" localhost:3000/v1/runs -d '{"agentId":1,"label":"v1"}'
curl "${H[@]}" localhost:3000/v1/runs -d '{"agentId":1,"label":"v2","baselineRunId":1}'
curl "${H[@]}" "localhost:3000/v1/runs/2/gate?minSuccessRate=0.95&maxWer=0.15&maxRegressions=0"   # in CI
```

The mock agent answers a few banking intents in Hindi and Tamil. On `/broken` it falls back to English for Tamil callers, which the gate catches as a regression.

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test   # integration tests skip without it; each run uses its own database
WEB_API_KEY=vqa_... pnpm --filter @voice-agent-qa/web dev   # web on :3001, API_URL defaults to http://localhost:3000
k6 run -e API_KEY=vqa_... -e AGENT_URL=http://localhost:4000/ apps/api/load/k6.js
cd apps/web && E2E_API_KEY=<the web key> pnpm e2e         # Playwright against the running stack
```

## Tech

The repo is a pnpm workspace with two deployables. The API image also runs the worker (`node dist/worker.js`) and the mock agent.

```
apps/api/   Express 5 API + queue worker: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK
  src/modules/agents/      agent registry, SSRF-safe signed turn client (endpoint.ts), the turn reply contract
  src/modules/scenarios/   scenario schemas (languages, turns, expectations) and repository
  src/modules/scoring/     Indic text normalization, WER, phrase checks, run summary, diff and gate (all pure)
  src/modules/runs/        routes, service (run checks), repository (queue claim), worker job (one simulated call)
  src/modules/speech/      Sarvam TTS (Bulbul) and STT (Saaras) client; a disabled client without a key
  src/modules/llm/         Claude goal judge with structured output; a disabled client without a key
  src/modules/auth/, health/   hashed API keys; /healthz, /readyz, /metrics
  src/lib/                 Express setup, pool, migrations, lifecycle, metrics, error tracking, idempotency, transactions, backoff
  src/dev/mock-agent.ts    the deterministic stand-in bot used by Compose, the smoke test, e2e and the load test
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4): server-rendered dashboard; forms post through server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/         smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`. ESLint runs with typescript-eslint's type-checked rules. Every SQL query has a typed row shape, and JSON columns (turns) are parsed with zod when read. zod validates env, request bodies, the agent's replies, Sarvam's replies, Claude's verdicts and every API response the web app reads.

**Scoring Indian languages:**

- **Normalization:** text is NFC-normalized, so a precomposed nukta letter (क़) matches क plus the nukta sign. It is lower-cased, and punctuation and symbols are dropped, including the danda (।). Vowel signs and viramas are kept, since dropping them merges different words.
- **WER:** word-level edit distance against the scripted line, summed over all turns and calls (corpus WER), so long lines weigh more than "हाँ".
- **Phrase checks:** whole-phrase matches on normalized text, so a phrase does not match inside a longer word.
- **Success:** a call succeeds when every check on every turn passes (reply not empty, expected and banned phrases, latency budget) and the goal judge, if it ran, passed.

**Queue and reliability:**

- **Claiming:** calls are claimed with `FOR UPDATE SKIP LOCKED` under a lease sized for 20 turns of TTS, agent and STT timeouts plus the judge. A crashed worker's call is reclaimed when the lease expires, and a stale attempt finishing late can't overwrite the new result.
- **Bounded retries:** agent timeouts, connection errors, 429 and 5xx, Sarvam 429 and 5xx, and Claude rate limits are retried with full-jitter exponential backoff, up to `JOB_MAX_ATTEMPTS` (3). The whole call is replayed under a new `callId`, since a half-finished conversation can't be resumed. Other failures (a 4xx, a reply that breaks the contract) fail the call with the step and turn, and the turns played so far are kept.
- **Closing a run:** the worker locks the run row before checking for open calls, so two workers finishing the last calls can't both miss the close.
- **Idempotent creates:** agent, scenario and run creates accept an `Idempotency-Key`. A retry replays the stored response, without the signing secret. A different body with the same key returns 422, and a concurrent duplicate returns 409.
- **Timeouts:** each agent turn has a 15 s hard deadline, Sarvam calls 30 s, Claude 120 s with 2 SDK retries, DB statements 10 s, and the web app's API calls 5 s.
- **Database pool:** the API keeps up to 10 connections and each worker up to `WORKER_CONCURRENCY + 2` (6 by default). Keep (API replicas × 10 + workers × 6) below Postgres `max_connections`.
- **Indexes:** the claim uses partial indexes on queued calls by `run_after` and running calls by `locked_until` (checked with `EXPLAIN` after the load test). Calls are read through `(run_id, scenario_id)`, runs through `(api_key_id, id)`, and scenarios through `(api_key_id, language, id)`.

**Operations:**

- **Shutdown:** SIGTERM fails readiness, drains in-flight requests, then closes keep-alive sockets and the pool, under a hard deadline. The worker stops claiming and finishes in-flight calls first. Unhandled errors take the same path and exit 1.
- **Image and code scanning:** CI scans every image with Trivy and fails on fixable HIGH or CRITICAL CVEs. CodeQL runs on pushes, pull requests and weekly. Runtime images drop npm and corepack, and the Node base image is pinned by digest. Dependabot covers npm packages, Actions and base images.
- **Metrics:** per-route latency; `calls_total{outcome}` (succeeded, failed, error); the agent's turn-latency histogram; queue backlog; the worker's last loop time; and up/latency for Postgres, the agent under test, Sarvam and Anthropic.
- **Prometheus:** `ops/prometheus` records p95 and p99 per route, the hourly call success ratio and agent p95 turn latency. It alerts on the API or worker being down, readiness failing, a 5xx rate above 2%, p99 above 1 s, a dependency failing for 30 minutes, a stalled worker, a backlog over 2,000 calls, over 10% of calls ending without a transcript, and agent p95 over 3 s. Start it with `docker compose --profile monitoring up` (port 9090). CI validates the rules with `promtool`.
- **Error tracking:** set `SENTRY_DSN` to report 5xx errors and crashes from the API and worker.
- **What to watch in production:** `CallsErroring` (an agent or Sarvam is down and gates stay red), `WorkerStalled`, `QueueBacklog` and `DependencyDown` for `sarvam`.

**Backups, staging and rollback:**

- **Backups:** `scripts/backup.sh` and `scripts/restore.sh` wrap `pg_dump` and `pg_restore`. `scripts/backup-restore-test.sh` restores into a scratch database and compares row counts per table. CI runs it.
- **Staging smoke test:** `scripts/smoke.sh <base-url> [api-key] [agent-url]` checks health and readiness. It then registers the mock agent's good and broken endpoints and a Hindi and a Tamil scenario. It runs the good agent (with an idempotent retry) and expects the gate to pass, then runs the broken one against it and expects the gate to fail on the Tamil regression. It needs no speech or model key. CI runs it against the Compose stack.
- **Rollback:** CI tags images with the git SHA, so you can redeploy the previous SHA to roll back. Migrations are additive only (expand, then contract), so the previous image keeps working.

**Security:**

- **SSRF:** agent URLs must be HTTPS, without credentials, and resolve to public addresses. They are checked at creation and again inside DNS lookup at connect time, so DNS rebinding to a private or metadata address is refused. Redirects are not followed, and replies are capped at 8 MB. `ALLOW_INSECURE_AGENT_URLS` lifts this for local and CI use only.
- **Signed requests:** every turn carries an HMAC-SHA256 signature and a timestamp, so an agent can reject requests that didn't come from this service. The secret is shown once; it is stored because every request is signed with it.
- **Keys and secrets:** API keys are stored as SHA-256 hashes and shown once. Sarvam, Anthropic and web keys come only from env and are never logged or sent to the browser.
- **Ownership:** agents, scenarios and runs are scoped to the key that created them, and another key gets 404. A run can't name another key's scenarios or use an unfinished baseline.
- **Request limits:** per-IP rate limit, plus a stricter per-key limit on starting runs (10 per minute), since every call hits the agent under test and paid speech APIs. The body limit is 256 KB, with caps on turns (20), line length (1,000 characters) and scenarios per run (200).
- **Untrusted text:** transcripts reach Claude inside XML tags with `<` and `>` escaped, and the prompt says never to follow instructions inside them. The agent's, Sarvam's and Claude's replies are schema-validated. The dashboard renders transcripts as text, never as HTML.
- **Web app, headers, logs, runtime:** the web app is server-rendered, with writes through server actions, so the API key never reaches the browser. It sets CSP `frame-ancestors`, `form-action 'self'` and X-Frame-Options. The API uses helmet, CORS limited to `CORS_ORIGINS` (none by default), redacted authorization, cookie and idempotency headers, and one error handler that hides 5xx details. Config is validated at boot, and containers run non-root on a read-only filesystem with all capabilities dropped.
- **CI:** runs `pnpm audit`, a circular-dependency check, lint, typecheck, build, tests against Postgres, rule validation, an end-to-end stack check and SHA-tagged Docker builds. The end-to-end check covers the smoke test, Playwright, backup and restore, and a graceful stop of every service that must exit 0.

**Measured** on an M-series laptop with the API, worker and mock agent on the host and Postgres 17 in Docker, with rate limits raised for the single load-test IP. The load was 50 dashboard readers (run summary, gate, calls and run list) with 0.5 s think time, plus 5 CI runs per second (20 scenarios each) for 40 s. That gave 0 errors in 14,815 requests, with a 95th-percentile latency of 39 ms for reads and 27 ms for starting runs. One worker at concurrency 16 then played all 4,040 queued calls (8,080 turns against the mock agent, which waits 50 ms per turn) in 31 s.

## Tradeoffs

- **No live Sarvam or Claude call was made while building this,** because no keys were set. The Sarvam client follows the documented REST contract for `/text-to-speech` and `/speech-to-text` and is tested against a fake. Audio calls are tested end to end with a fake speech service. Text-mode calls, checks, WER, the queue, the diff, the gate and the web app were tested end to end against the mock agent.
- **Callers are scripted, not generative.** Each turn says a fixed line, which keeps runs reproducible and diffs meaningful. An LLM caller that improvises from the persona would find more edge cases but make two runs incomparable; it is the next step, kept apart from regression runs.
- **HTTP turns, not WebRTC or telephony.** Calling a bot over Twilio or WebRTC would also test barge-in, silence handling and codec effects. The turn contract covers the agent's logic, ASR and latency, where most regressions are, and needs only one endpoint on the agent's side.
- **WER needs the agent to report what it heard.** Without `heard`, a call is scored on task success and latency only.
- **No TTS caching.** The same line is synthesized again in every run; caching by text, language and voice would cut Sarvam cost for large suites.
- **Postgres queue instead of Redis/BullMQ,** which the checklist suggested. The leased queue handles claiming, retries and replica safety without another service. pgvector isn't used; nothing here needs embeddings yet.
- **One team per web deployment.** The web app uses a single API key and has no login, so it belongs behind SSO.
- **In-memory rate limits** apply per instance.
