CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- A voice agent under test: an HTTPS endpoint that takes one caller turn and returns the agent's reply.
-- Immutable once created, so old runs keep pointing at what they tested. The secret signs every request we send it.
CREATE TABLE agents (
  id              bigserial PRIMARY KEY,
  api_key_id      bigint NOT NULL REFERENCES api_keys(id),
  name            text NOT NULL,
  url             text NOT NULL,
  mode            text NOT NULL CHECK (mode IN ('text', 'audio')),
  signing_secret  text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, name)
);
CREATE INDEX agents_owner_idx ON agents (api_key_id, id DESC);

-- A scripted caller: language, persona, the goal the judge checks, and the turns with their expectations. Immutable.
CREATE TABLE scenarios (
  id              bigserial PRIMARY KEY,
  api_key_id      bigint NOT NULL REFERENCES api_keys(id),
  name            text NOT NULL,
  language        text NOT NULL,
  persona         text NOT NULL DEFAULT '',
  goal            text NOT NULL DEFAULT '',
  turns           jsonb NOT NULL,
  max_latency_ms  int NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (api_key_id, name)
);
CREATE INDEX scenarios_owner_idx ON scenarios (api_key_id, language, id);

CREATE TABLE runs (
  id               bigserial PRIMARY KEY,
  api_key_id       bigint NOT NULL REFERENCES api_keys(id),
  agent_id         bigint NOT NULL REFERENCES agents(id),
  label            text NOT NULL DEFAULT '',
  baseline_run_id  bigint REFERENCES runs(id),
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'done')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz
);
CREATE INDEX runs_owner_idx ON runs (api_key_id, id DESC);

-- One simulated call per scenario: a queue job that plays every turn against the agent and scores the transcript.
CREATE TABLE calls (
  id            bigserial PRIMARY KEY,
  run_id        bigint NOT NULL REFERENCES runs(id),
  scenario_id   bigint NOT NULL REFERENCES scenarios(id),
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts      int NOT NULL DEFAULT 0,
  run_after     timestamptz NOT NULL DEFAULT now(),
  locked_until  timestamptz,
  turns         jsonb,
  ref_words     int,
  word_errors   int,
  p95_latency_ms int,
  success       boolean,
  judge         jsonb,
  error         text,
  finished_at   timestamptz,
  UNIQUE (run_id, scenario_id)
);
CREATE INDEX calls_ready_idx ON calls (run_after, id) WHERE status = 'queued';
CREATE INDEX calls_stale_idx ON calls (locked_until) WHERE status = 'running';
