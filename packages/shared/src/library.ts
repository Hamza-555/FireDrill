import { z } from "zod";
import { ActionType } from "./experiment";

// ── The Experiment Library ────────────────────────────────────────────
//
// A curated catalog of chaos experiments FireDrill knows how to run safely.
// It is the single source of truth for *what fault types exist* and *which
// services can take them*, and it is what turns the plan stage from "LLM
// invents experiments" into "LLM selects from a vetted menu".
//
// Two things make an experiment runnable against a given service:
//   1. The action is mechanically possible for that service (a flagd flag
//      exists, or it is a container we can kill/throttle). That is the
//      template's `supported_services`.
//   2. The service is actually deployed and emitting telemetry right now.
//      That is what recon discovered.
// A fault is only offered to the planner when BOTH hold — see capabilityMap().
//
// The runner (apps/runner/src/actions/flagd.ts) is the authority on the flag
// mechanics; the service lists here MUST stay in sync with the flag maps
// there. If you add a service->flag mapping in the runner, add it here too.

export const TelemetrySignal = z.enum(["traces", "logs", "metrics"]);
export type TelemetrySignal = z.infer<typeof TelemetrySignal>;

// Default fault parameters for a template. `target_container` and the full
// `duration_s`/param validation live in ActionParams; these are just the
// starting knobs the planner may tune within the action's limits.
export const TemplateParams = z.object({
  duration_s: z.number().int().min(5).max(300),
  latency_ms: z.number().int().min(10).max(10_000).optional(),
  error_rate: z.number().min(0).max(1).optional(),
  cpu_load_pct: z.number().int().min(10).max(100).optional(),
});
export type TemplateParams = z.infer<typeof TemplateParams>;

// "*" means "any discovered service" (minus the infra denylist below).
export const SupportedServices = z.union([
  z.literal("*"),
  z.array(z.string().min(1)).min(1),
]);
export type SupportedServices = z.infer<typeof SupportedServices>;

export const ExperimentTemplate = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  action_type: ActionType,
  // One-line summary and how the fault is actually injected.
  description: z.string(),
  mechanism: z.string(),
  supported_services: SupportedServices,
  default_params: TemplateParams,
  // The observability hypothesis: which signals should reveal this fault and
  // what a good alert would look like. Feeds the planner's expected_detection.
  expected_signals: z.array(TelemetrySignal).min(1),
  expected_alert: z.string(),
  success_criteria: z.string(),
  blast_radius: z.string(),
  safety: z.string(),
});
export type ExperimentTemplate = z.infer<typeof ExperimentTemplate>;

// Scaffolding that runs the experiment harness itself — never a target. Killing
// flagd would disable our own error/latency injection; killing the load
// generator removes the traffic we observe; telemetry-docs is a static helper.
//
// FireDrill's own services are here too, and this is not paranoia: they emit
// GenAI telemetry (self-observability), so recon discovers them like any other
// service. cpu-stressing "firedrill-agent" would throttle the orchestrator
// mid-run; killing it would abort the audit that ordered the kill.
export const INFRA_SERVICES = [
  "flagd",
  "load-generator",
  "telemetry-docs",
  "firedrill-agent",
  "firedrill-runner",
];

// ── The catalog ───────────────────────────────────────────────────────
// One entry per whitelisted action. Service lists mirror the runner's flag
// maps; "*" actions apply to any discovered non-infra container.
export const EXPERIMENT_LIBRARY: ExperimentTemplate[] = [
  {
    id: "latency-injection",
    title: "Downstream latency",
    action_type: "latency",
    description:
      "Inject multi-second added latency into a service's responses to test whether slow dependencies are detected before users feel them.",
    mechanism:
      "flagd slowdown flags (imageSlowLoad, intlShippingSlowdown) — the demo's own latency scenarios, hot-reloaded.",
    // frontend/image-provider share imageSlowLoad; shipping uses intlShippingSlowdown.
    supported_services: ["frontend", "frontend-web", "image-provider", "shipping"],
    default_params: { duration_s: 120, latency_ms: 5000 },
    expected_signals: ["traces", "metrics"],
    expected_alert:
      "A p99/p95 latency alert on the affected service's span duration.",
    success_criteria:
      "Trace p99 rises above baseline within the window and a latency alert fires within the max time-to-detect.",
    blast_radius:
      "Callers of the slowed service inherit the latency; user-facing pages that fan out to it get slower.",
    safety: "Time-boxed; the flag is restored on revert and on runner shutdown.",
  },
  {
    id: "error-injection",
    title: "Dependency errors",
    action_type: "errors",
    description:
      "Force a fraction of a service's responses to fail, testing whether the error surfaces as an alert rather than silently degrading a page.",
    mechanism:
      "flagd failure flags (adFailure, cartFailure, paymentFailure, recommendationCacheFailure).",
    supported_services: ["ad", "cart", "payment", "recommendation"],
    default_params: { duration_s: 120, error_rate: 0.5 },
    expected_signals: ["traces", "logs"],
    expected_alert:
      "An error-rate or error-log-count alert on the failing service.",
    success_criteria:
      "Error rate climbs above baseline and an error alert fires within the max time-to-detect.",
    blast_radius:
      "Callers may retry, cascade, or degrade; a checkout-path failure is user-visible.",
    safety: "Time-boxed; the failure flag is reverted automatically.",
  },
  {
    id: "kill-restart",
    title: "Container kill + restart",
    action_type: "kill-restart",
    description:
      "Kill a container and let the orchestrator restart it, testing whether the outage and recovery are noticed and whether dependents survive the blip.",
    mechanism: "dockerode SIGKILL followed by container start.",
    supported_services: "*",
    default_params: { duration_s: 60 },
    expected_signals: ["traces", "metrics"],
    expected_alert:
      "An availability / request-failure alert covering the outage gap.",
    success_criteria:
      "A gap in successful requests or a failure spike appears during the kill, and an availability alert fires.",
    blast_radius:
      "Anything calling the killed service errors until it is back and healthy.",
    safety:
      "The container restarts immediately; no persistent state is changed.",
  },
  {
    id: "cpu-exhaustion",
    title: "CPU exhaustion",
    action_type: "cpu-stress",
    description:
      "Throttle a container's CPU to simulate a resource-starved node, testing whether the resulting latency/saturation is detected.",
    mechanism:
      "dockerode CFS quota throttle (reversible; safe on distroless images).",
    supported_services: "*",
    default_params: { duration_s: 120, cpu_load_pct: 90 },
    expected_signals: ["traces", "metrics"],
    expected_alert:
      "A latency or CPU/saturation alert on the throttled service.",
    success_criteria:
      "The service's latency degrades under throttle and a latency or resource alert fires.",
    blast_radius:
      "The throttled service slows; its callers inherit the latency.",
    safety:
      "The prior CPU quota is restored on revert and on runner shutdown.",
  },
];

// ── Capability resolution ─────────────────────────────────────────────

/** The template for an action type, or undefined if none is catalogued. */
export function templateFor(action: ActionType): ExperimentTemplate | undefined {
  return EXPERIMENT_LIBRARY.find((t) => t.action_type === action);
}

/**
 * Resolve a template's supported services against what recon actually
 * discovered. "*" expands to every discovered non-infra service; an explicit
 * list is intersected with the discovered set. The result is the set of
 * services this fault can be run on *right now*.
 */
export function resolveTargets(
  template: ExperimentTemplate,
  discovered: string[],
): string[] {
  const live = discovered.filter((s) => !INFRA_SERVICES.includes(s));
  if (template.supported_services === "*") return live;
  const liveSet = new Set(live);
  return template.supported_services.filter((s) => liveSet.has(s));
}

/**
 * Build the capability map: which discovered services can take each action.
 * This is what the planner is allowed to choose from, and what the runner
 * will actually accept.
 */
export function capabilityMap(
  discovered: string[],
): Record<ActionType, string[]> {
  const map = {} as Record<ActionType, string[]>;
  for (const t of EXPERIMENT_LIBRARY) {
    map[t.action_type] = resolveTargets(t, discovered);
  }
  return map;
}

/** True if `action` can be run against `service` given what is discovered. */
export function isSupported(
  action: ActionType,
  service: string,
  discovered: string[],
): boolean {
  const t = templateFor(action);
  if (!t) return false;
  return resolveTargets(t, discovered).includes(service);
}
