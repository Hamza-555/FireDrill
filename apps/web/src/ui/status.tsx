/**
 * Every "what does this state mean" decision in one file.
 *
 * The color contract (see index.css): violet is the agent thinking, ember is
 * chaos being injected, amber is a warning, green is good, red is bad. That
 * mapping is why `running` is ember and `auditing` is violet — at a glance you
 * can tell whether FireDrill is currently breaking something or reasoning
 * about it, which is the single most useful thing to know during a demo.
 */

import {
  AGENTS,
  agentForEvent,
  agentForStage,
  type AgentIdT,
  type AgentSpec,
} from "@firedrill/shared";

/** Translucent version of a token, for pill backgrounds and borders. */
function tint(color: string, pct: number): string {
  return `color-mix(in oklch, ${color} ${pct}%, transparent)`;
}

interface Tone {
  label: string;
  color: string;
  /** Live states breathe; terminal states sit still. */
  live?: boolean;
}

// ── Experiment status ─────────────────────────────────────────────────────

const STATUS: Record<string, Tone> = {
  planned: { label: "Planned", color: "var(--color-faint)" },
  running: { label: "Injecting", color: "var(--color-ember)", live: true },
  observing: { label: "Observing", color: "var(--color-info)", live: true },
  auditing: { label: "Auditing", color: "var(--color-accent-hi)", live: true },
  completed: { label: "Completed", color: "var(--color-ok)" },
  failed: { label: "Failed", color: "var(--color-danger)" },
  aborted: { label: "Aborted", color: "var(--color-danger)" },
};

// ── Finding severity ──────────────────────────────────────────────────────

const SEVERITY: Record<string, Tone> = {
  critical: { label: "Critical", color: "var(--color-danger)" },
  high: { label: "High", color: "var(--color-ember)" },
  medium: { label: "Medium", color: "var(--color-warn)" },
  low: { label: "Low", color: "var(--color-faint)" },
};

// ── Remediation approval state ────────────────────────────────────────────

const APPROVAL: Record<string, Tone> = {
  pending: { label: "Awaiting approval", color: "var(--color-warn)" },
  approved: { label: "Applying", color: "var(--color-accent-hi)", live: true },
  applied: { label: "Live in SigNoz", color: "var(--color-ok)" },
  failed: { label: "Failed", color: "var(--color-danger)" },
  rejected: { label: "Rejected", color: "var(--color-faint)" },
};

// A create_watchdog IS applied, but into n8n. "Live in SigNoz" would be a
// claim anyone can disprove by opening SigNoz — and the entire reason this
// remediation exists is that SigNoz cannot host it.
export const OUT_OF_BAND_APPROVAL: Record<string, Tone> = {
  approved: { label: "Creating in n8n", color: "var(--color-accent-hi)", live: true },
  applied: { label: "Live in n8n", color: "var(--color-ok)" },
};

// Advisory fixes (config_suggestion) have no write path — approving one accepts
// a recommendation for the team to implement in their own code.
const ADVISORY_APPROVAL: Record<string, Tone> = {
  approved: { label: "Recording", color: "var(--color-accent-hi)", live: true },
  applied: { label: "Accepted", color: "var(--color-ok)" },
};

// ── Audit run stage ───────────────────────────────────────────────────────
// One color per pipeline stage, so a run in flight reads as a sequence of
// distinct actors rather than one undifferentiated "loading".

export const STAGE: Record<string, Tone> = {
  recon: { label: "Mapping topology", color: "var(--color-accent-2)", live: true },
  plan: { label: "Designing experiments", color: "var(--color-accent-hi)", live: true },
  execute: { label: "Injecting fault", color: "var(--color-ember)", live: true },
  observe: { label: "Watching for impact", color: "var(--color-info)", live: true },
  audit: { label: "Auditing detection", color: "var(--color-accent-hi)", live: true },
  remediate: { label: "Proposing fixes", color: "var(--color-ok)", live: true },
  score: { label: "Scoring", color: "var(--color-warn)", live: true },
  report: { label: "Writing report", color: "var(--color-fg)", live: true },
  done: { label: "Done", color: "var(--color-ok)" },
};

// ── The five agents ───────────────────────────────────────────────────────
// The roster itself lives in @firedrill/shared (names, roles, which stages
// each owns, and whether it calls an LLM) — the agent stamps those ids onto
// event rows, so this file only decides what they look like.
//
// Each agent takes the color of the stage it is best known for, which is what
// makes a run legible as a hand-off between specialists rather than one long
// spinner: violet appears, ember appears, blue appears, green appears.

export const AGENT_COLOR: Record<AgentIdT, string> = {
  recon: "var(--color-accent-2)",
  planner: "var(--color-accent-hi)",
  chaos: "var(--color-ember)",
  auditor: "var(--color-info)",
  remediation: "var(--color-ok)",
};

export function agentColor(agent: AgentSpec | null | undefined): string {
  return agent ? AGENT_COLOR[agent.id] : "var(--color-faint)";
}

/** The agent behind a timeline event row. null = a person, or nobody. */
export { agentForEvent, agentForStage, AGENTS };

/**
 * Small attribution chip: "Chaos Agent". Used on timeline rows and in the
 * run progress readout, so every line of the story has a named author.
 */
export function AgentChip({
  agent,
  live,
}: {
  agent: AgentSpec;
  live?: boolean;
}) {
  const color = AGENT_COLOR[agent.id];
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[0.65rem] font-medium"
      style={{ color, borderColor: tint(color, 26), background: tint(color, 10) }}
      title={agent.role}
    >
      <span
        aria-hidden
        className={`h-1 w-1 rounded-full ${live ? "fd-breathe" : ""}`}
        style={{ background: color }}
      />
      {agent.name}
    </span>
  );
}

const UNKNOWN: Tone = { label: "—", color: "var(--color-faint)" };

// ── The pill ──────────────────────────────────────────────────────────────

function Pill({
  tone,
  raw,
  size = "md",
}: {
  tone: Tone;
  /** Fallback label when the state isn't one we know. */
  raw?: string;
  size?: "sm" | "md";
}) {
  const pad = size === "sm" ? "px-2 py-0.5 text-[0.7rem]" : "px-2.5 py-1 text-xs";
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border font-medium ${pad}`}
      style={{
        color: tone.color,
        borderColor: tint(tone.color, 28),
        background: tint(tone.color, 12),
      }}
    >
      <span
        aria-hidden
        className={`h-1.5 w-1.5 rounded-full ${tone.live ? "fd-breathe" : ""}`}
        style={{
          background: tone.color,
          boxShadow: `0 0 8px ${tint(tone.color, 90)}`,
        }}
      />
      {tone.label === "—" && raw ? raw : tone.label}
    </span>
  );
}

export function StatusPill({
  status,
  size,
}: {
  status: string;
  size?: "sm" | "md";
}) {
  return <Pill tone={STATUS[status] ?? UNKNOWN} raw={status} size={size} />;
}

export function SeverityPill({
  severity,
  size,
}: {
  severity: string;
  size?: "sm" | "md";
}) {
  return <Pill tone={SEVERITY[severity] ?? UNKNOWN} raw={severity} size={size} />;
}

// `advisory` = a config_suggestion: approving it records a decision, it does not
// write anything to SigNoz. Labelling those "Live in SigNoz" is a claim the
// product cannot back — open SigNoz during the demo and the thing isn't there.
export function ApprovalPill({
  state,
  size,
  advisory,
  outOfBand,
}: {
  state: string;
  size?: "sm" | "md";
  advisory?: boolean;
  /** Applied somewhere other than SigNoz (create_watchdog -> n8n). */
  outOfBand?: boolean;
}) {
  const tone =
    advisory && ADVISORY_APPROVAL[state]
      ? ADVISORY_APPROVAL[state]
      : outOfBand && OUT_OF_BAND_APPROVAL[state]
        ? OUT_OF_BAND_APPROVAL[state]
        : (APPROVAL[state] ?? UNKNOWN);
  return <Pill tone={tone} raw={state} size={size} />;
}

export function StagePill({ stage, size }: { stage: string; size?: "sm" | "md" }) {
  return <Pill tone={STAGE[stage] ?? UNKNOWN} raw={stage} size={size} />;
}

/** Human label for a stage, for prose ("Injecting fault (2/6)"). */
export function stageLabel(stage: string | null | undefined): string {
  if (!stage) return "Starting";
  return STAGE[stage]?.label ?? stage;
}

export function stageColor(stage: string | null | undefined): string {
  if (!stage) return "var(--color-accent-hi)";
  return STAGE[stage]?.color ?? "var(--color-accent-hi)";
}

/**
 * "Chaos Agent · Injecting fault" — who is working, then what they are doing.
 * Falls back to the bare stage label for `score`/`report`, which are
 * deterministic post-processing and have no agent to name.
 */
export function stageWithAgent(stage: string | null | undefined): string {
  const label = stageLabel(stage);
  const agent = agentForStage(stage);
  return agent ? `${agent.name} · ${label}` : label;
}
