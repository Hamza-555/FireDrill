import { z } from "zod";
import { ActionType } from "./experiment";
import { type Capabilities, namesFor } from "./capabilities";

// ── The Experiment Library ────────────────────────────────────────────
//
// A curated catalog of chaos experiments FireDrill knows how to run safely, and
// the menu the planner selects from. It never invents an experiment; it picks a
// (template, service) pair that is possible RIGHT NOW.
//
// The rule that shapes this file: a template declares HOW its targets are found,
// never WHICH services they are. Capability comes from the runner
// (GET /capabilities — live containers + flags actually present in the demo's
// flag file) and is resolved at plan time. Rename a service, remove a flag, stop
// a container, add a new one: the catalog follows automatically, because there
// is no second list to update.
//
// Two families of mechanism, and the difference is the whole reason this
// rewrite exists:
//
//   APP-LEVEL (latency, errors) go through the demo's own flagd flags. High
//   fidelity — they are the failures the demo's authors built — but they exist
//   for only a handful of services, and their magnitude is whatever the flag
//   does, not what we asked for.
//
//   CONTAINER-LEVEL (kill-restart, cpu-stress, pause, memory-pressure,
//   network-partition) act on Docker. They work on EVERY container, need
//   nothing from the application, and are what make the whole catalog testable
//   instead of just the flagged few.

export const TelemetrySignal = z.enum(["traces", "logs", "metrics"]);
export type TelemetrySignal = z.infer<typeof TelemetrySignal>;

export const TemplateParams = z.object({
  duration_s: z.number().int().min(5).max(300),
  latency_ms: z.number().int().min(10).max(10_000).optional(),
  error_rate: z.number().min(0).max(1).optional(),
  cpu_load_pct: z.number().int().min(10).max(100).optional(),
  memory_limit_pct: z.number().int().min(5).max(90).optional(),
});
export type TemplateParams = z.infer<typeof TemplateParams>;

// How a template's live targets are derived. Never a literal service list
// except for `named`, which exists for the one case where a specific container
// IS the experiment (the collector).
export const TargetRule = z.discriminatedUnion("kind", [
  // Every running, permitted container in the target project.
  z.object({ kind: z.literal("any_container") }),
  // Only services the demo ships a flag for, for this action.
  z.object({ kind: z.literal("flagged") }),
  // A specific container, by name, because the template is about that thing.
  z.object({ kind: z.literal("named"), services: z.array(z.string()).min(1) }),
]);
export type TargetRule = z.infer<typeof TargetRule>;

// Where the fault actually becomes visible. Hard-won: a fault is not
// necessarily observable on the service it hits. Kill or partition a container
// and it stops emitting entirely — zero errors, because zero everything. The
// planner and the audit both need this to avoid expecting a signal in a place
// that is structurally incapable of producing one.
// "pipeline" is the odd one out and the reason this enum earns its keep: the
// fault lands on the telemetry system itself, so the signal is on NO service.
// Every service stays healthy and stops reporting at the same moment, which
// means an alert scoped to any single service is structurally incapable of
// catching it — only a rule watching ingestion volume can.
export const SignalLocation = z.enum(["target", "callers", "both", "pipeline"]);
export type SignalLocation = z.infer<typeof SignalLocation>;

export const ExperimentTemplate = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  action_type: ActionType,
  description: z.string(),
  mechanism: z.string(),
  targets: TargetRule,
  default_params: TemplateParams,
  expected_signals: z.array(TelemetrySignal).min(1),
  signal_lands_on: SignalLocation,
  expected_alert: z.string(),
  success_criteria: z.string(),
  blast_radius: z.string(),
  safety: z.string(),
  /** Measured behaviour, so the planner stops writing fictional hypotheses. */
  observed_reality: z.string().optional(),
  /** Needs an explicit nod in the UI before it is offered. */
  high_blast_radius: z.boolean().default(false),
});
export type ExperimentTemplate = z.infer<typeof ExperimentTemplate>;

// ── The catalog ───────────────────────────────────────────────────────
export const EXPERIMENT_LIBRARY: ExperimentTemplate[] = [
  // ── App-level (flag-driven) ──────────────────────────────────────
  {
    id: "latency-injection",
    title: "Downstream latency",
    action_type: "latency",
    description:
      "Inject multi-second added latency into a service's responses to test whether slow dependencies are detected before users feel them.",
    mechanism:
      "flagd slowdown flags (imageSlowLoad, intlShippingSlowdown) — the demo's own latency scenarios, hot-reloaded.",
    targets: { kind: "flagged" },
    default_params: { duration_s: 180, latency_ms: 5000 },
    expected_signals: ["traces", "metrics"],
    signal_lands_on: "callers",
    observed_reality:
      "The delay is often served by the proxy in front of the target, so the target's own p99 barely moves. Measured: image-provider stayed flat while frontend-proxy p99 went 2501ms -> 10004ms.",
    expected_alert:
      "A p99/p95 latency alert on whichever service actually serves the delay — usually the proxy or the caller, not the target.",
    success_criteria:
      "Trace p99 rises above baseline on the target OR one of its callers, and a latency alert fires within the max time-to-detect.",
    blast_radius:
      "Callers of the slowed service inherit the latency; user-facing pages that fan out to it get slower.",
    safety: "Time-boxed; the flag is restored on revert and on runner shutdown.",
    high_blast_radius: false,
  },
  {
    id: "error-injection",
    title: "Dependency errors",
    action_type: "errors",
    description:
      "Force a fraction of a service's responses to fail, testing whether the error surfaces as an alert rather than silently degrading a page.",
    mechanism:
      "flagd failure flags (adFailure, cartFailure, paymentFailure, recommendationCacheFailure, productCatalogFailure).",
    targets: { kind: "flagged" },
    default_params: { duration_s: 180, error_rate: 0.5 },
    expected_signals: ["traces", "logs"],
    signal_lands_on: "both",
    observed_reality:
      "Yield varies enormously by service, so never size a count threshold from the requested percentage. Measured: product-catalog is by far the strongest — 185 error spans on the target, 510 on frontend, 14 on checkout. ad is an ON/OFF flag with no rate at all and yields ~4% (4 spans in 106 requests). cart is the weakest: even at a true 100% it produced ZERO error spans, because its callers swallow and retry — the pain surfaced earlier as checkout p99 going 2266ms -> 138686ms instead. Prefer product-catalog when the drill needs a measurable error rate.",
    expected_alert:
      "An error-rate alert on the failing service, OR a latency/throughput alert on its callers when retries absorb the errors.",
    success_criteria:
      "Error spans climb above baseline somewhere in the call chain, and an alert covering that signal fires within the max time-to-detect.",
    blast_radius:
      "Callers may retry, cascade, or degrade; a checkout-path failure is user-visible.",
    safety: "Time-boxed; the failure flag is reverted automatically.",
    high_blast_radius: false,
  },

  // ── Container-level (universal) ──────────────────────────────────
  {
    id: "kill-restart",
    title: "Container kill + restart",
    action_type: "kill-restart",
    description:
      "Take a container down for the window and bring it back, testing whether a full outage is noticed and whether dependents survive it.",
    mechanism:
      "dockerode stop (immediate, no auto-restart) held for the window, then start.",
    targets: { kind: "any_container" },
    default_params: { duration_s: 90 },
    expected_signals: ["traces", "metrics"],
    signal_lands_on: "callers",
    observed_reality:
      "The killed service emits NOTHING while down — its own error rate stays at exactly zero, which reads as 'healthy' to any rule watching it. Measured twice: product-catalog went 714 requests -> 0 with 0 errors while frontend logged 338 errors and checkout 12; recommendation went 57 -> 0 while frontend logged 148.",
    expected_alert:
      "An error-rate alert on the callers, or an availability alert on the target's request volume collapsing — NOT the target's own error rate.",
    success_criteria:
      "The target's request volume collapses while its callers error, and an alert covering that fires within the max time-to-detect.",
    blast_radius:
      "Anything calling the killed service errors until it is back and healthy.",
    safety:
      "Docker's restart policy does not revive an operator-initiated stop, so the outage lasts exactly the window; the runner starts it again on revert and on shutdown.",
    high_blast_radius: false,
  },
  {
    id: "cpu-exhaustion",
    title: "CPU exhaustion",
    action_type: "cpu-stress",
    description:
      "Throttle a container's CPU to simulate a resource-starved node, testing whether the resulting latency and saturation are detected.",
    mechanism:
      "dockerode CFS quota throttle (reversible; safe on distroless images, which have no shell to run a stress binary in).",
    targets: { kind: "any_container" },
    default_params: { duration_s: 180, cpu_load_pct: 90 },
    expected_signals: ["traces", "metrics"],
    signal_lands_on: "both",
    observed_reality:
      "The most reliable and largest signal in the catalog, and it reproduces. Measured twice on product-catalog: p99 44ms -> 1400ms on the target, cascading to frontend 120 -> 2275ms, recommendation 21 -> 1344ms, checkout ~8900ms. Errors stay at zero throughout — callers block rather than fail.",
    expected_alert:
      "A latency or CPU/saturation alert on the throttled service; its callers' p99 will move too.",
    success_criteria:
      "The service's latency degrades under throttle and a latency or resource alert fires within the max time-to-detect.",
    blast_radius:
      "The throttled service slows; its callers inherit the latency and may exhaust their own thread pools.",
    safety: "The prior CPU quota is restored on revert and on runner shutdown.",
    high_blast_radius: false,
  },
  {
    id: "dependency-hang",
    title: "Dependency hang (timeout)",
    action_type: "pause",
    description:
      "Freeze a service mid-flight so callers block on it instead of getting a fast failure — the classic missing-timeout incident.",
    mechanism:
      "Docker pause (freezer cgroup). The container stays up and holds its TCP connections, so callers wait on their own deadlines rather than getting connection-refused.",
    targets: { kind: "any_container" },
    default_params: { duration_s: 90 },
    expected_signals: ["traces", "metrics"],
    signal_lands_on: "callers",
    observed_reality:
      "Measured on recommendation: frontend p99 went 29089ms -> 83421ms while the frozen service emitted nothing at all (its exporter is frozen with it), so the target looks idle rather than broken. Everything observable is on the callers — p99 climbing toward their timeout ceiling, then error spans once deadlines expire.",
    expected_alert:
      "A p99 latency alert on the CALLERS, or a timeout/deadline-exceeded error alert. A rule watching the target itself cannot fire — it has no data to fire on.",
    success_criteria:
      "Caller p99 climbs toward their timeout and an alert covering caller latency or errors fires within the max time-to-detect.",
    blast_radius:
      "Callers block on the frozen service and may exhaust connection pools; the effect propagates up the call chain.",
    safety:
      "Unpause restores the process exactly as it was — no restart, no state loss. Reverted on window expiry and on runner shutdown.",
    high_blast_radius: false,
  },
  {
    id: "memory-pressure",
    title: "Memory pressure",
    action_type: "memory-pressure",
    description:
      "Squeeze a container's memory limit so it runs against a ceiling, testing whether GC pressure and OOM kills are detected before users are.",
    mechanism:
      "dockerode memory-limit update (Memory + MemorySwap pinned together, so the kernel applies pressure instead of swapping around it).",
    targets: { kind: "any_container" },
    default_params: { duration_s: 180, memory_limit_pct: 25 },
    expected_signals: ["traces", "metrics"],
    signal_lands_on: "both",
    observed_reality:
      "Measured on cart at 25% (160MB -> 40MB): the target's own p99 went 157ms -> 6237ms, and errors appeared upstream — frontend 0 -> 20, checkout 0 -> 2. Reverts cleanly with no OOM kill at 25%. Squeeze harder and the kernel OOM-kills the process, which the restart policy then quietly repairs — an availability event that leaves almost no trace, which is exactly the blind spot worth auditing.",
    expected_alert:
      "A container memory or restart-count alert, or a latency alert once GC pressure bites. An OOM kill may show only as a brief gap in the target's traces.",
    success_criteria:
      "Latency degrades or the container restarts under pressure, and an alert covering memory, restarts, or the resulting latency fires.",
    blast_radius:
      "The squeezed service slows or restarts; callers see latency and, on an OOM kill, a short outage.",
    safety:
      "The original Memory and MemorySwap are captured and restored verbatim, including the case where there was no limit at all.",
    high_blast_radius: false,
  },
  {
    id: "network-partition",
    title: "Network partition",
    action_type: "network-partition",
    description:
      "Detach a service from the network so it is unreachable while still running — the split-brain case where the service believes it is healthy and its callers disagree.",
    mechanism:
      "Docker network disconnect for the window, then reconnect with the original endpoint aliases restored.",
    targets: { kind: "any_container" },
    default_params: { duration_s: 90 },
    expected_signals: ["traces", "metrics"],
    signal_lands_on: "callers",
    observed_reality:
      "Measured on ad: request volume collapsed 26 -> 0 while the service stayed up, and DNS survived the reconnect (aliases are captured and restored). Note what did NOT happen — frontend logged zero errors, because ad is an optional widget it degrades around. On an optional dependency the ONLY signal is the target's volume going to zero; on a required one, expect caller errors instead. While partitioned the service cannot reach the collector either, so it emits nothing: telemetry identical to being dead, though the process is fine.",
    expected_alert:
      "An availability alert on the target's request volume collapsing to zero, plus a connection-error alert on the callers. Volume is the reliable one: a caller that degrades gracefully around an optional dependency never errors at all.",
    success_criteria:
      "Callers show connection errors while the target goes quiet, and an alert covering caller errors fires within the max time-to-detect.",
    blast_radius:
      "Every caller of the partitioned service fails or retries until it is reattached.",
    safety:
      "Endpoint aliases are captured before disconnecting and restored on reconnect — without that, service discovery would stay broken after the experiment ended.",
    high_blast_radius: false,
  },
  {
    id: "collector-outage",
    title: "Telemetry collector outage",
    action_type: "kill-restart",
    description:
      "Take the OpenTelemetry collector down: the system keeps serving users perfectly while every signal you monitor it with disappears. Tests whether you can detect being blind.",
    mechanism: "dockerode stop on the collector, held for the window, then start.",
    targets: { kind: "named", services: ["otel-collector"] },
    default_params: { duration_s: 60 },
    expected_signals: ["traces", "metrics", "logs"],
    signal_lands_on: "pipeline",
    observed_reality:
      "Unlike every other experiment, the fault is the ABSENCE of data everywhere at once. Nothing in the application is broken, so no application alert can fire. The collector emits no traces of its own either, so its per-service numbers are empty before AND during: the fault is visible only in system-wide totals. Measured: total spans 6337 -> 20 and services reporting 17 -> 7 over a 120s outage. CRITICALLY, no SigNoz rule catches this. A span-volume rule with operator '<' stayed inactive through a 3.5-minute total outage, with and without alertOnAbsent, because the query returns NO SERIES rather than a low value and a threshold rule has nothing to compare. The collector's own otelcol_receiver_accepted_spans metric shows matching gaps — it ships through the collector that died. Every in-band signal stops at the same instant.",
    expected_alert:
      "Nothing inside SigNoz can catch this, and that is the finding. Detection has to be OUT OF BAND — a dead-man's switch outside the telemetry pipeline that checks fresh spans are still arriving and alerts when they stop. An in-SigNoz volume rule looks like coverage, reads green, and never fires.",
    success_criteria:
      "Trace and metric volume collapse across ALL services simultaneously while the app stays healthy, and the drill reports the blackout as an uncoverable blind spot rather than proposing a rule that cannot fire.",
    blast_radius:
      "No user-facing impact. Total observability loss for the window — including FireDrill's own measurements, which is the point.",
    safety:
      "Short window by default. The collector restarts clean; buffered telemetry from that window is lost, which is itself the finding.",
    high_blast_radius: true,
  },
];

// ── Capability resolution ─────────────────────────────────────────────

/** The template for an action type, or undefined if none is catalogued. */
export function templateFor(action: ActionType): ExperimentTemplate | undefined {
  // Prefer the general template. Two templates can share an action_type —
  // "kill-restart" is both the generic container kill and the collector outage
  // — and a caller who did not say which target they mean wants the general
  // one. Use templateForTarget when the target is known; it is almost always
  // known, and getting this wrong is expensive (see the note there).
  const candidates = EXPERIMENT_LIBRARY.filter((t) => t.action_type === action);
  return candidates.find((t) => t.targets.kind !== "named") ?? candidates[0];
}

/**
 * The template for an action against a SPECIFIC service.
 *
 * A `named` template wins over a general one, because it exists precisely to
 * say "this container is a special case". Concretely: collector-outage and
 * kill-restart are both `kill-restart`, and resolving a collector outage to the
 * generic template got two things wrong at once — the fault was treated as
 * landing on callers rather than on the pipeline, and the generic template's
 * measured-history text ("product-catalog went 714 requests -> 0 while frontend
 * logged 338 errors") was fed to the auditor, which reported those numbers as
 * this experiment's results. They appeared, identically, in two consecutive
 * runs of an experiment that measured no per-service data at all.
 */
export function templateForTarget(
  action: ActionType,
  serviceName?: string | null,
): ExperimentTemplate | undefined {
  const candidates = EXPERIMENT_LIBRARY.filter((t) => t.action_type === action);
  if (candidates.length <= 1) return candidates[0];
  if (serviceName) {
    const named = candidates.find(
      (t) => t.targets.kind === "named" && t.targets.services.includes(serviceName),
    );
    if (named) return named;
  }
  return candidates.find((t) => t.targets.kind !== "named") ?? candidates[0];
}

/** Every template that can run against `service` given live capability. */
export function templatesFor(
  service: string,
  caps: Capabilities,
): ExperimentTemplate[] {
  return EXPERIMENT_LIBRARY.filter((t) =>
    resolveTargets(t, caps).includes(service),
  );
}

/**
 * The services this template can run against RIGHT NOW.
 *
 * Matching is alias-tolerant on purpose: recon names services from traces
 * ("frontend-web") while Docker names them from compose ("frontend"), and a
 * target resolved on one side must still be findable on the other.
 */
export function resolveTargets(
  template: ExperimentTemplate,
  caps: Capabilities,
): string[] {
  const permitted = new Set(caps.containers.flatMap(namesFor));

  switch (template.targets.kind) {
    case "any_container":
      return caps.containers;
    case "flagged": {
      const flagged =
        template.action_type === "errors"
          ? caps.flags.errors
          : template.action_type === "latency"
            ? caps.flags.latency
            : [];
      // A flag can name a service whose container is stopped; the runner
      // reports only running ones, so intersect rather than trust the flag.
      return flagged.filter((s) => permitted.has(s));
    }
    case "named":
      return template.targets.services.filter((s) => permitted.has(s));
  }
}

/**
 * Build the capability map the planner chooses from: which services can take
 * each action, given what is live. Actions with no possible target are omitted
 * entirely rather than offered as empty — the planner should never see a fault
 * it cannot run.
 */
export function capabilityMap(
  caps: Capabilities,
): Partial<Record<ActionType, string[]>> {
  const map: Partial<Record<ActionType, string[]>> = {};
  for (const t of EXPERIMENT_LIBRARY) {
    const targets = resolveTargets(t, caps);
    if (!targets.length) continue;
    // Two templates can share an action (kill-restart and collector-outage);
    // union them so the action's full target set is offered.
    map[t.action_type] = [
      ...new Set([...(map[t.action_type] ?? []), ...targets]),
    ];
  }
  return map;
}

/** True if `action` can be run against `service` given live capability. */
export function isSupported(
  action: ActionType,
  service: string,
  caps: Capabilities,
): boolean {
  return (capabilityMap(caps)[action] ?? []).includes(service);
}
