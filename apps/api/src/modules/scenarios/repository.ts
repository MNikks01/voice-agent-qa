import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import { Turn, type Language, type NewScenario } from "./schemas.js";

interface ScenarioRow {
  id: string;
  name: string;
  language: Language;
  persona: string;
  goal: string;
  turns: unknown;
  max_latency_ms: number;
  created_at: Date;
}

const toScenario = (r: ScenarioRow) => ({
  id: Number(r.id),
  name: r.name,
  language: r.language,
  persona: r.persona,
  goal: r.goal,
  turns: Turn.array().parse(r.turns),
  maxLatencyMs: r.max_latency_ms,
  createdAt: r.created_at.toISOString(),
});
export type Scenario = ReturnType<typeof toScenario>;

const COLUMNS = "id, name, language, persona, goal, turns, max_latency_ms, created_at";

export class ScenarioRepository {
  constructor(private readonly pool: pg.Pool) {}

  async create(owner: number, s: NewScenario): Promise<Scenario> {
    const { rows } = await this.pool.query<ScenarioRow>(
      `INSERT INTO scenarios (api_key_id, name, language, persona, goal, turns, max_latency_ms) VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${COLUMNS}`,
      [owner, s.name, s.language, s.persona, s.goal, JSON.stringify(s.turns), s.maxLatencyMs],
    );
    return toScenario(rows[0]!);
  }

  async get(owner: number, id: number): Promise<Scenario | undefined> {
    const { rows } = await this.pool.query<ScenarioRow>(`SELECT ${COLUMNS} FROM scenarios WHERE id = $1 AND api_key_id = $2`, [id, owner]);
    return rows[0] && toScenario(rows[0]);
  }

  async list(owner: number, page: PageQuery, language?: Language) {
    const { rows } = await this.pool.query<ScenarioRow>(
      `SELECT ${COLUMNS} FROM scenarios WHERE api_key_id = $1 AND ($2::text IS NULL OR language = $2) ORDER BY id LIMIT $3 OFFSET $4`,
      [owner, language ?? null, page.limit, page.offset],
    );
    return rows.map(toScenario);
  }

  /** Ids of the owner's scenarios for a run: the ones named, or all of them (optionally one language), up to `cap` + 1 so the caller can refuse. */
  async pick(owner: number, ids: number[] | undefined, language: Language | undefined, cap: number): Promise<number[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM scenarios WHERE api_key_id = $1 AND ($2::bigint[] IS NULL OR id = ANY($2)) AND ($3::text IS NULL OR language = $3)
       ORDER BY id LIMIT $4`,
      [owner, ids ?? null, language ?? null, cap + 1],
    );
    return rows.map((r) => Number(r.id));
  }
}
