import { z } from "zod";
import { ActionType, ExpectedDetection } from "./experiment";
import { TelemetrySignal, templateFor, resolveTargets } from "./library";
import { RemediationActionType } from "./remediation";
import type { RemediationActionType as RemediationActionTypeT } from "./remediation";
import type { Capabilities } from "./capabilities";

// Playbooks: what to attack, how, and what should notice.
//
// One representation behind three entry points, so they cannot drift: the
// one-click audit's checkboxes (an ad-hoc playbook), a YAML file committed to a
// repo (a saved playbook), and an LLM draft from a plain-English ask.
//
// The shape is Kubernetes-flavoured (apiVersion/kind/metadata/spec) so it reads,
// diffs and reviews like config an SRE already knows. Everything is optional
// except what cannot be defaulted, so the smallest useful playbook is a name and
// a list of services.
//
// Two planning modes, chosen by whether `spec.steps` is present:
//
//   explicit  steps are listed, so expansion is deterministic: no LLM, same
//             experiments every run. Use in CI and scheduled drills.
//   ai        no steps, so the planner designs them, constrained to
//             spec.targets.services x spec.plan.actions.
//
// A playbook composes the SigNoz surface the agent already has: the three typed
// queries via expected signals, alert rules by name, and the write path via the
// remediation policy. It introduces no query DSL, which the query-builder
// timebox in CLAUDE.md forbids.

export const PLAYBOOK_API_VERSION = "firedrill/v1";

// ── Targets ───────────────────────────────────────────────────────────
// "*" means every service recon discovered, minus infra and minus `exclude`.
export const PlaybookTargets = z.object({
  services: z
    .union([z.literal("*"), z.array(z.string().min(1)).min(1)])
    .default("*"),
  // Always applied on top of the built-in INFRA_SERVICES denylist.
  exclude: z.array(z.string().min(1)).default([]),
});
export type PlaybookTargets = z.infer<typeof PlaybookTargets>;

// ── Per-step fault parameters ─────────────────────────────────────────
// A subset of ActionParams: target_container is derived per service at
// expansion time, so a step describes the fault, not the victim.
export const PlaybookStepParams = z.object({
  duration_s: z.number().int().min(5).max(300).optional(),
  latency_ms: z.number().int().min(10).max(10_000).optional(),
  jitter_ms: z.number().int().min(0).max(5_000).optional(),
  error_rate: z.number().min(0).max(1).optional(),
  error_status_code: z.number().int().min(400).max(599).optional(),
  cpu_load_pct: z.number().int().min(10).max(100).optional(),
  memory_limit_pct: z.number().int().min(5).max(90).optional(),
});
export type PlaybookStepParams = z.infer<typeof PlaybookStepParams>;

// ── The detection hypothesis ──────────────────────────────────────────
// The heart of the product: what SHOULD notice this fault. Every field has a
// defensible default pulled from the library template at expansion time, so an
// SRE only writes the ones they have an opinion about.
export const PlaybookExpectation = z.object({
  // false = "we expect this to be invisible and that's accepted" (a documented
  // blind spot rather than an unknown one).
  should_alert: z.boolean().default(true),
  // The SigNoz alert rule expected to fire, by name. 04-observe checks the
  // alert that actually fired against this.
  alert_name: z.string().min(1).nullable().default(null),
  max_time_to_detect_s: z.number().int().min(10).max(900).default(120),
  signals: z.array(TelemetrySignal).min(1).optional(),
  rationale: z.string().optional(),
});
export type PlaybookExpectation = z.infer<typeof PlaybookExpectation>;

// ── A step ────────────────────────────────────────────────────────────
export const PlaybookStep = z.object({
  name: z.string().min(1).optional(),
  action: ActionType,
  // Narrow this step to specific services; omitted = spec.targets.services.
  // Each resolved service becomes its own experiment (a step fans out).
  services: z.array(z.string().min(1)).min(1).optional(),
  params: PlaybookStepParams.default({}),
  expect: PlaybookExpectation.default({}),
  hypothesis: z.string().optional(),
  // Keep a step in the file but skip this run, better than commenting it out,
  // because it still reviews and diffs.
  skip: z.boolean().default(false),
});
export type PlaybookStep = z.infer<typeof PlaybookStep>;

// ── AI planning constraints (used when `steps` is absent) ─────────────
export const PlaybookPlan = z.object({
  // Fault types the planner may choose from. Empty/omitted = all catalogued.
  actions: z.array(ActionType).default([]),
  max_experiments: z.number().int().min(1).max(5).default(2),
  // Free-text steer, e.g. "focus on the checkout path".
  focus: z.string().optional(),
});
export type PlaybookPlan = z.infer<typeof PlaybookPlan>;

// ── Execution policy ──────────────────────────────────────────────────
export const PlaybookExecution = z.object({
  // Sequential only, and not a placeholder for future parallelism: concurrent
  // faults make the observation window uninterpretable (you cannot attribute a
  // latency spike to one of two simultaneous injections) and compound blast
  // radius. Recorded explicitly so the constraint is visible, not implicit.
  mode: z.literal("sequential").default("sequential"),
  // Abort the remaining steps if one fails to inject. Default false: a runner
  // hiccup on step 1 shouldn't cost you the rest of the drill.
  stop_on_failure: z.boolean().default(false),
  // Quiet gap between experiments so one fault's tail doesn't bleed into the
  // next one's baseline window.
  cooldown_s: z.number().int().min(0).max(600).default(30),
});
export type PlaybookExecution = z.infer<typeof PlaybookExecution>;

// ── Remediation policy ────────────────────────────────────────────────
//
// Re-exported from ./remediation rather than restated. It WAS a second copy of
// the same list, and a duplicated enum in this repo has drifted every single
// time, the runner's wire contract silently rejected chaos actions the
// planner was allowed to choose, for exactly this reason. One list, one place.
export const RemediationAction = RemediationActionType;
export type RemediationAction = RemediationActionTypeT;

export const PlaybookRemediation = z.object({
  // Run 06-remediate to propose fixes for whatever the audit finds.
  propose: z.boolean().default(true),
  // Which fix types may be proposed. Narrow this to keep a drill read-only in
  // spirit ("suggest, don't offer to write").
  //
  // create_watchdog belongs in the default. It was added to the enum with the
  // n8n work and this literal was not updated with it, so every ad-hoc audit
  // launched from the UI silently forbade the one fix that works for a
  // telemetry blackout: stage 06 proposed it, the policy filter dropped it, and
  // the drill fell back to a written suggestion. Only the committed
  // telemetry-blackout.yaml, which names the action explicitly, ever produced a
  // watchdog. Approval is still required, and remediation already degrades to
  // config_suggestion when n8n is not configured.
  allow: z
    .array(RemediationAction)
    .default([
      "create_alert",
      "create_dashboard",
      "create_watchdog",
      "config_suggestion",
    ]),
  // Applying a fix to SigNoz ALWAYS requires human approval, this field exists
  // to make that explicit in the artifact, and is rejected if set to false.
  require_approval: z.literal(true).default(true),
});
export type PlaybookRemediation = z.infer<typeof PlaybookRemediation>;

// ── Guardrails ────────────────────────────────────────────────────────
export const PlaybookGuardrails = z.object({
  // Total injected fault time across all steps. A cheap "this drill cannot run
  // for an hour by accident" check, validated before anything is injected.
  max_total_fault_s: z.number().int().min(5).max(3600).default(900),
  // Hard ceiling on how many experiments a run may create.
  max_experiments: z.number().int().min(1).max(20).default(6),
});
export type PlaybookGuardrails = z.infer<typeof PlaybookGuardrails>;

// ── The document ──────────────────────────────────────────────────────
export const PlaybookMetadata = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  owner: z.string().optional(),
  tags: z.array(z.string().min(1)).default([]),
});
export type PlaybookMetadata = z.infer<typeof PlaybookMetadata>;

export const PlaybookSpec = z.object({
  targets: PlaybookTargets.default({}),
  steps: z.array(PlaybookStep).min(1).optional(),
  plan: PlaybookPlan.default({}),
  execution: PlaybookExecution.default({}),
  remediation: PlaybookRemediation.default({}),
  guardrails: PlaybookGuardrails.default({}),
});
export type PlaybookSpec = z.infer<typeof PlaybookSpec>;

export const Playbook = z.object({
  apiVersion: z.literal(PLAYBOOK_API_VERSION).default(PLAYBOOK_API_VERSION),
  kind: z.literal("Playbook").default("Playbook"),
  metadata: PlaybookMetadata,
  spec: PlaybookSpec.default({}),
});
export type Playbook = z.infer<typeof Playbook>;

/** True when the playbook lists its own steps (deterministic, no LLM). */
export function isExplicit(pb: Playbook): boolean {
  return Array.isArray(pb.spec.steps) && pb.spec.steps.length > 0;
}

// ── Expansion ─────────────────────────────────────────────────────────
//
// Turn a playbook + what recon actually discovered into concrete experiments.
// Deterministic and pure, no DB, no LLM, no network, so it is trivially
// testable and the UI can preview exactly what a run will do before running it.

export interface ExpandedExperiment {
  service_name: string;
  action_type: ActionType;
  hypothesis: string;
  params: Record<string, unknown>;
  expected_detection: ExpectedDetection;
  step_name: string;
}

export interface ExpansionResult {
  experiments: ExpandedExperiment[];
  /** Human-readable reasons things were dropped, surfaced, never silent. */
  warnings: string[];
  /** Total seconds of injected fault across the expansion. */
  totalFaultSeconds: number;
}

/**
 * Resolve `spec.targets` against live capability, then apply `exclude`.
 *
 * Harness containers (flagd, load-generator) are already absent from
 * caps.containers, the runner refuses them at the source rather than every
 * caller re-filtering a denylist it might forget to update.
 */
export function resolveTargetServices(
  targets: PlaybookTargets,
  caps: Capabilities,
): string[] {
  const excluded = new Set(targets.exclude);
  const live = caps.containers.filter((s) => !excluded.has(s));
  if (targets.services === "*") return live;
  const liveSet = new Set(live);
  return targets.services.filter((s) => liveSet.has(s));
}

/**
 * Expand an explicit playbook into experiments. Each step fans out across its
 * resolved services, and every (service, action) pair is checked against the
 * Experiment Library, a step targeting a service that cannot take that fault
 * is dropped with a warning rather than dispatched to a runner that will
 * reject it. Guardrails are enforced here, before anything is injected.
 */
export function expandPlaybook(
  pb: Playbook,
  caps: Capabilities,
): ExpansionResult {
  const warnings: string[] = [];
  const experiments: ExpandedExperiment[] = [];
  const steps = pb.spec.steps ?? [];
  const defaultTargets = resolveTargetServices(pb.spec.targets, caps);

  for (const [i, step] of steps.entries()) {
    const label = step.name ?? `${step.action} (step ${i + 1})`;
    if (step.skip) {
      warnings.push(`"${label}": skipped (skip: true).`);
      continue;
    }

    const template = templateFor(step.action);
    if (!template) {
      warnings.push(`"${label}": unknown action "${step.action}", dropped.`);
      continue;
    }

    // Step-level services override spec.targets, but are still intersected with
    // reality: a playbook written against staging shouldn't silently no-op here.
    let services = step.services ?? defaultTargets;
    if (step.services) {
      const excluded = new Set(pb.spec.targets.exclude);
      const liveSet = new Set(caps.containers.filter((s) => !excluded.has(s)));
      const missing = step.services.filter((s) => !liveSet.has(s));
      if (missing.length) {
        warnings.push(
          `"${label}": ${missing.join(", ")} not discovered (or excluded), skipped.`,
        );
      }
      services = step.services.filter((s) => liveSet.has(s));
    }

    // The library is the authority on which faults a service can actually take.
    const runnable = resolveTargets(template, caps);
    const supported = services.filter((s) => runnable.includes(s));
    const unsupported = services.filter((s) => !runnable.includes(s));
    if (unsupported.length) {
      warnings.push(
        `"${label}": ${step.action} is not supported on ${unsupported.join(", ")}, dropped.`,
      );
    }
    if (!supported.length) {
      warnings.push(`"${label}": no runnable target services, step produced nothing.`);
      continue;
    }

    for (const service of supported) {
      const duration = step.params.duration_s ?? template.default_params.duration_s;
      const params: Record<string, unknown> = {
        ...template.default_params,
        ...stripUndefined(step.params),
        target_container: service,
        duration_s: duration,
      };

      experiments.push({
        service_name: service,
        action_type: step.action,
        step_name: label,
        hypothesis:
          step.hypothesis ??
          `${template.title} on ${service}: ${template.success_criteria}`,
        params,
        expected_detection: {
          should_alert: step.expect.should_alert,
          expected_alert_name: step.expect.alert_name,
          max_time_to_detect_s: step.expect.max_time_to_detect_s,
          expected_signals: step.expect.signals ?? template.expected_signals,
          rationale:
            step.expect.rationale ??
            (step.expect.should_alert
              ? template.expected_alert
              : "Documented blind spot: no alert expected for this fault."),
        },
      });
    }
  }

  // Guardrails, enforced before injection, reported rather than thrown so the
  // UI can preview the trimmed plan.
  const capped = experiments.slice(0, pb.spec.guardrails.max_experiments);
  if (capped.length < experiments.length) {
    warnings.push(
      `Guardrail max_experiments=${pb.spec.guardrails.max_experiments}: ` +
        `dropped ${experiments.length - capped.length} experiment(s).`,
    );
  }

  const totalFaultSeconds = capped.reduce(
    (n, e) => n + Number(e.params.duration_s ?? 0),
    0,
  );

  return { experiments: capped, warnings, totalFaultSeconds };
}

/**
 * Guardrail check that must BLOCK a run (as opposed to trimming it). Returns an
 * error string, or null when the expansion is safe to execute.
 */
export function checkGuardrails(
  pb: Playbook,
  result: ExpansionResult,
): string | null {
  if (!result.experiments.length) {
    return "playbook expanded to zero runnable experiments";
  }
  const max = pb.spec.guardrails.max_total_fault_s;
  if (result.totalFaultSeconds > max) {
    return (
      `playbook injects ${result.totalFaultSeconds}s of fault, over the ` +
      `max_total_fault_s guardrail of ${max}s`
    );
  }
  return null;
}

function stripUndefined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

// ── LLM-facing draft (#5, AI playbook generation) ─────────────────────
//
// A FLAT shape for the model to fill in, deliberately not the Playbook schema
// itself: unions ("*" | string[]), nested defaults, and policy blocks make an
// awkward tool schema and invite malformed output. The model describes the
// drill; draftToPlaybook() assembles the real document around it, so generated
// playbooks are structurally identical to hand-written ones.
export const PlaybookDraftStep = z.object({
  name: z.string().min(1),
  action: ActionType,
  services: z.array(z.string().min(1)).min(1),
  duration_s: z.number().int().min(5).max(300),
  latency_ms: z.number().int().min(10).max(10_000).optional(),
  error_rate: z.number().min(0).max(1).optional(),
  cpu_load_pct: z.number().int().min(10).max(100).optional(),
  hypothesis: z.string().min(1),
  should_alert: z.boolean(),
  alert_name: z.string().nullable(),
  max_time_to_detect_s: z.number().int().min(10).max(900),
  signals: z.array(TelemetrySignal).min(1),
});
export type PlaybookDraftStep = z.infer<typeof PlaybookDraftStep>;

export const PlaybookDraft = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  tags: z.array(z.string().min(1)).default([]),
  steps: z.array(PlaybookDraftStep).min(1).max(6),
  reasoning: z.string(),
});
export type PlaybookDraft = z.infer<typeof PlaybookDraft>;

/**
 * Assemble a validated Playbook from an LLM draft. Takes the INPUT type and
 * parses internally: `tags` has a default, so what a caller holds after a
 * structured LLM call is the pre-default shape.
 */
export function draftToPlaybook(input: z.input<typeof PlaybookDraft>): Playbook {
  const draft = PlaybookDraft.parse(input);
  // Union of every service the steps touch, the document then states its own
  // blast radius at the top rather than leaving it implied by the steps.
  const services = [...new Set(draft.steps.flatMap((s) => s.services))];

  return Playbook.parse({
    metadata: {
      name: draft.name,
      description: draft.description,
      tags: draft.tags,
    },
    spec: {
      targets: { services: services.length ? services : "*" },
      steps: draft.steps.map((s) => ({
        name: s.name,
        action: s.action,
        services: s.services,
        params: stripUndefined({
          duration_s: s.duration_s,
          latency_ms: s.latency_ms,
          error_rate: s.error_rate,
          cpu_load_pct: s.cpu_load_pct,
        }),
        hypothesis: s.hypothesis,
        expect: {
          should_alert: s.should_alert,
          alert_name: s.alert_name,
          max_time_to_detect_s: s.max_time_to_detect_s,
          signals: s.signals,
        },
      })),
    },
  });
}

// ── Convenience constructors ──────────────────────────────────────────

/**
 * The ad-hoc playbook behind the one-click audit's checkboxes: attack these
 * services with these fault types, letting the planner design the specifics.
 * Selecting nothing means "no constraint", the original one-click behaviour.
 */
export function selectionPlaybook(input: {
  services: string[];
  actions: ActionType[];
  maxExperiments?: number;
  // A scheduled drill carries its schedule's name, so the run it produces is
  // traceable to the schedule that caused it rather than looking like someone
  // clicked the button at 2am.
  name?: string;
  description?: string;
  tags?: string[];
}): Playbook {
  return Playbook.parse({
    metadata: {
      name: input.name ?? "one-click-audit",
      description:
        input.description ?? "Ad-hoc audit launched from the FireDrill UI.",
      tags: input.tags ?? ["ad-hoc"],
    },
    spec: {
      targets: { services: input.services.length ? input.services : "*" },
      plan: {
        actions: input.actions,
        max_experiments: input.maxExperiments ?? 2,
      },
    },
  });
}
