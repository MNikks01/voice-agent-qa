import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";

describe("loadConfig", () => {
  it("applies safe defaults", () => {
    const c = loadConfig({ DATABASE_URL: "postgres://u:p@localhost:5432/db" });
    expect(c).toMatchObject({ PORT: 3000, RUN_RATE_LIMIT_PER_MINUTE: 10, ALLOW_INSECURE_AGENT_URLS: false, MAX_SCENARIOS_PER_RUN: 200 });
    expect(c.SARVAM_API_KEY).toBeUndefined();
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
  });
  it("treats empty strings as unset", () => {
    const c = loadConfig({ DATABASE_URL: "postgres://x/db", ANTHROPIC_API_KEY: "", SARVAM_API_KEY: "" });
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
    expect(c.SARVAM_API_KEY).toBeUndefined();
  });
  it("fails fast on bad values", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: "postgres://x/db", WORKER_CONCURRENCY: "0" })).toThrow(/WORKER_CONCURRENCY/);
    expect(() => loadConfig({ DATABASE_URL: "postgres://x/db", ALLOW_INSECURE_AGENT_URLS: "maybe" })).toThrow(/ALLOW_INSECURE_AGENT_URLS/);
  });
});
