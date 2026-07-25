// The five agents, and which part of the pipeline each one is.
//
// FireDrill is not one model in a loop. It is five specialists with different
// jobs, different tools, and — importantly — different amounts of judgment.
// Two of them do not call an LLM at all, and that is a design position rather
// than an omission: recon derives a dependency graph from traces (arithmetic,
// not opinion) and chaos executes a whitelisted action (a list, not a choice).
// Putting a model in either place would add cost, latency and a way to be
// wrong, and buy nothing. The LLM is used exactly where the work is judgment:
// deciding what to break, deciding whether the monitoring did its job, and
// deciding what alert would have caught it.
//
// This file is the single source of truth for that roster. The agent stamps
// event rows with these ids; the web renders them. Neither invents its own.
import { z } from "zod";
import type { AuditRunStageT } from "./audit-run";
import type { ExperimentEventType } from "./experiment";

export const AgentId = z.enum([
  "recon",
  "planner",
  "chaos",
  "auditor",
  "remediation",
]);
export type AgentIdT = z.infer<typeof AgentId>;

export interface AgentSpec {
  id: AgentIdT;
  /** Display name. */
  name: string;
  /** One line: what this agent is for. */
  role: string;
  /** Does it call an LLM? Claimed accurately — see the note above. */
  reasons: boolean;
  /** Pipeline stages this agent owns, in order. */
  stages: AuditRunStageT[];
  /** What it actually touches, for the UI. */
  tools: string[];
}

export const AGENTS: Record<AgentIdT, AgentSpec> = {
  recon: {
    id: "recon",
    name: "Recon Agent",
    role: "Learns the architecture from live traces — no diagram required",
    reasons: false,
    stages: ["recon"],
    tools: ["SigNoz traces (Query Builder)", "runner /capabilities"],
  },
  planner: {
    id: "planner",
    name: "Planner Agent",
    role: "Designs experiments against the real topology, and predicts which alert should catch each one",
    reasons: true,
    stages: ["plan"],
    tools: ["Claude", "SigNoz alert rules (read)", "runner /capabilities"],
  },
  chaos: {
    id: "chaos",
    name: "Chaos Agent",
    role: "Injects the fault — whitelisted actions, demo containers only, always reverted",
    reasons: false,
    stages: ["execute"],
    tools: ["Docker", "flagd feature flags"],
  },
  auditor: {
    id: "auditor",
    name: "Audit Agent",
    role: "Measures what the fault did, then grades the monitoring on whether it noticed",
    reasons: true,
    // Two stages, deliberately: `observe` gathers facts with no model in the
    // loop, and `audit` is where judgment happens. Same agent, one half of it
    // deterministic — measurement should not be negotiable.
    stages: ["observe", "audit"],
    tools: [
      "SigNoz traces / logs / metrics",
      "SigNoz alerts (read)",
      "SigNoz MCP server",
      "Claude",
    ],
  },
  remediation: {
    id: "remediation",
    name: "Remediation Agent",
    role: "Writes the alert that was missing — into SigNoz, after a human approves it",
    reasons: true,
    stages: ["remediate"],
    tools: ["Claude", "SigNoz alerts (write)", "SigNoz dashboards (write)"],
  },
};

/** Roster order — the order they run in. */
export const AGENT_ORDER: AgentIdT[] = [
  "recon",
  "planner",
  "chaos",
  "auditor",
  "remediation",
];

export function isAgentId(value: unknown): value is AgentIdT {
  return typeof value === "string" && value in AGENTS;
}

/**
 * Which agent owns a pipeline stage. `score` and `report` return null on
 * purpose — they are deterministic post-processing, not an agent, and dressing
 * them up as one would be the exact overclaim this file exists to avoid.
 */
export function agentForStage(stage: string | null | undefined): AgentSpec | null {
  if (!stage) return null;
  for (const id of AGENT_ORDER) {
    if ((AGENTS[id].stages as string[]).includes(stage)) return AGENTS[id];
  }
  return null;
}

/**
 * Which agent a row in `ai_spend` belongs to. That column stores the pipeline
 * filename ("02-plan", "05-audit") rather than the bare stage, plus
 * "playbook-generate" for the Planner's other job — drafting a playbook from a
 * plain-English request — so normalise before looking up.
 */
export function agentForSpendStage(stage: string): AgentSpec | null {
  if (stage === "playbook-generate") return AGENTS.planner;
  return agentForStage(stage.replace(/^\d+-/, ""));
}

const EVENT_AGENT: Record<ExperimentEventType, AgentIdT | null> = {
  planned: "planner",
  injected: "chaos",
  impact_observed: "auditor",
  alert_fired: "auditor",
  alert_missed: "auditor",
  audit: "auditor",
  remediation_proposed: "remediation",
  approval: null, // a human — the whole point of the gate
  remediation_applied: "remediation",
  completed: null,
};

/** Which agent produced a timeline event. null = a person, or nobody. */
export function agentForEventType(type: string): AgentSpec | null {
  const id = EVENT_AGENT[type as ExperimentEventType];
  return id ? AGENTS[id] : null;
}

/**
 * Resolve the agent behind a stored `experiment_events.actor`. Rows written
 * before agents were named say "agent" or "runner", so fall back to the event
 * type, which maps onto the roster exactly.
 */
export function agentForEvent(
  actor: string | null | undefined,
  type: string,
): AgentSpec | null {
  if (isAgentId(actor)) return AGENTS[actor];
  return agentForEventType(type);
}
