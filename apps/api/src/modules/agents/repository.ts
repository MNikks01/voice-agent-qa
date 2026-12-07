import { randomBytes } from "node:crypto";
import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import type { NewAgent } from "./schemas.js";

interface AgentRow {
  id: string;
  name: string;
  url: string;
  mode: "text" | "audio";
  created_at: Date;
}

const toAgent = (r: AgentRow) => ({ id: Number(r.id), name: r.name, url: r.url, mode: r.mode, createdAt: r.created_at.toISOString() });
export type Agent = ReturnType<typeof toAgent>;

export class AgentRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** The signing secret is returned here once; it is stored because every request to the agent is signed with it. */
  async create(owner: number, a: NewAgent): Promise<Agent & { signingSecret: string }> {
    const secret = `vqs_${randomBytes(24).toString("base64url")}`;
    const { rows } = await this.pool.query<AgentRow>(
      "INSERT INTO agents (api_key_id, name, url, mode, signing_secret) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, url, mode, created_at",
      [owner, a.name, a.url, a.mode, secret],
    );
    return { ...toAgent(rows[0]!), signingSecret: secret };
  }

  async get(owner: number, id: number): Promise<Agent | undefined> {
    const { rows } = await this.pool.query<AgentRow>(
      "SELECT id, name, url, mode, created_at FROM agents WHERE id = $1 AND api_key_id = $2",
      [id, owner],
    );
    return rows[0] && toAgent(rows[0]);
  }

  async list(owner: number, page: PageQuery) {
    const { rows } = await this.pool.query<AgentRow>(
      "SELECT id, name, url, mode, created_at FROM agents WHERE api_key_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3",
      [owner, page.limit, page.offset],
    );
    return rows.map(toAgent);
  }
}
