import type { AgentRepository } from "../agents/repository.js";
import type { ScenarioRepository } from "../scenarios/repository.js";
import type { RunRepository } from "./repository.js";
import type { NewRun } from "./schemas.js";

export type StartResult = { error: string } | { id: number; calls: number };

/** Checks a run request against the key's agents and scenarios, then queues one simulated call per scenario. */
export class RunService {
  constructor(
    private readonly agents: AgentRepository,
    private readonly scenarios: ScenarioRepository,
    private readonly runs: RunRepository,
    private readonly o: { speechEnabled: boolean; maxScenarios: number },
  ) {}

  async start(owner: number, req: NewRun): Promise<StartResult> {
    const agent = await this.agents.get(owner, req.agentId);
    if (!agent) return { error: "agentId not found" };
    if (agent.mode === "audio" && !this.o.speechEnabled)
      return { error: "Audio agents need SARVAM_API_KEY; use a text-mode agent instead" };

    const ids = await this.scenarios.pick(owner, req.scenarioIds, req.language, this.o.maxScenarios);
    if (req.scenarioIds && ids.length !== req.scenarioIds.length) return { error: "scenarioIds name scenarios that are not yours" };
    if (!ids.length) return { error: "no scenarios match; create one first" };
    if (ids.length > this.o.maxScenarios) return { error: `a run can call at most ${this.o.maxScenarios} scenarios` };

    if (req.baselineRunId !== undefined) {
      const baseline = await this.runs.get(owner, req.baselineRunId);
      if (!baseline) return { error: "baselineRunId not found" };
      if (baseline.status !== "done") return { error: "the baseline run has not finished" };
    }

    const id = await this.runs.create(owner, { agentId: agent.id, label: req.label, baselineRunId: req.baselineRunId ?? null }, ids);
    return { id, calls: ids.length };
  }
}
