import { z } from "zod";

// ── Chaos actions (runner whitelist — keep in sync with apps/runner) ──
//
// Two families, and the difference decides what can be tested:
//
//   APP-LEVEL (latency, errors) run through the demo's own flagd flags, so they
//   only work on services the app wrote a failure flag for. High fidelity where
//   available, unavailable everywhere else.
//
//   CONTAINER-LEVEL (the rest) act on Docker itself, so they work on ANY
//   container in the target project and keep working when the app changes.
//   These are what make the whole service catalog testable rather than the six
//   services that happen to be flagged.
//
// Never hardcode which services support what — ask the runner. It reports live
// capability (running containers + flags actually present in the flag file);
// see resolveTargets() in library.ts.
export const ActionType = z.enum([
  "latency",
  "errors",
  "kill-restart",
  "cpu-stress",
  "pause",
  "memory-pressure",
  "network-partition",
]);
export type ActionType = z.infer<typeof ActionType>;

export const ActionParams = z.object({
  target_container: z.string().min(1),
  duration_s: z.number().int().min(5).max(300),
  // latency
  latency_ms: z.number().int().min(10).max(10_000).optional(),
  jitter_ms: z.number().int().min(0).max(5_000).optional(),
  // errors
  error_rate: z.number().min(0).max(1).optional(),
  error_status_code: z.number().int().min(400).max(599).optional(),
  // cpu-stress
  cpu_load_pct: z.number().int().min(10).max(100).optional(),
  // memory-pressure: squeeze to this % of the container's current limit.
  // 25 leaves a quarter of it — enough to force GC pressure, and low enough to
  // risk a real OOM kill, which is the point.
  memory_limit_pct: z.number().int().min(5).max(90).optional(),
});
export type ActionParams = z.infer<typeof ActionParams>;

// What the plan stage says SHOULD happen in SigNoz when we inject this fault.
export const ExpectedDetection = z.object({
  should_alert: z.boolean(),
  expected_alert_name: z.string().nullable(),
  max_time_to_detect_s: z.number().int().min(10).max(900),
  expected_signals: z.array(z.enum(["traces", "logs", "metrics"])).min(1),
  rationale: z.string(),
});
export type ExpectedDetection = z.infer<typeof ExpectedDetection>;

export const ExperimentStatus = z.enum([
  "planned",
  "running",
  "observing",
  "auditing",
  "completed",
  "failed",
  "aborted",
]);
export type ExperimentStatus = z.infer<typeof ExperimentStatus>;

// DB row: experiments
export const Experiment = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  service_id: z.string().uuid(),
  hypothesis: z.string(),
  action_type: ActionType,
  params: ActionParams,
  expected_detection: ExpectedDetection,
  status: ExperimentStatus,
  started_at: z.string().datetime({ offset: true }).nullable(),
  ended_at: z.string().datetime({ offset: true }).nullable(),
  created_at: z.string().datetime({ offset: true }),
});
export type Experiment = z.infer<typeof Experiment>;

// ── Live timeline (experiment_events) ─────────────────────────────
export const ExperimentEventType = z.enum([
  "planned",
  "injected",
  "impact_observed",
  "alert_fired",
  "alert_missed",
  "audit",
  "remediation_proposed",
  "approval",
  "remediation_applied",
  "completed",
]);
export type ExperimentEventType = z.infer<typeof ExperimentEventType>;

export const ExperimentEvent = z.object({
  id: z.string().uuid(),
  experiment_id: z.string().uuid(),
  type: ExperimentEventType,
  actor: z.string(), // "agent" | "runner" | user email
  body: z.record(z.unknown()),
  created_at: z.string().datetime({ offset: true }),
});
export type ExperimentEvent = z.infer<typeof ExperimentEvent>;

// ── LLM structured output: plan stage (02-plan) ───────────────────
export const PlannedExperiment = z.object({
  service_name: z.string(),
  hypothesis: z.string(),
  action_type: ActionType,
  params: ActionParams,
  expected_detection: ExpectedDetection,
  blast_radius: z.string(), // plain-English: what else might be affected
});
export type PlannedExperiment = z.infer<typeof PlannedExperiment>;

export const PlanOutput = z.object({
  experiments: z.array(PlannedExperiment).min(1).max(5),
  reasoning: z.string(),
});
export type PlanOutput = z.infer<typeof PlanOutput>;

// Impact on a service that CALLS the target (from topology_edges).
//
// Some faults are invisible on the service they hit. Kill a container and it
// simply stops emitting: the target shows requests falling to zero and zero
// errors, which reads as "no impact". The failure surfaces one hop up, where
// callers get connection errors. Recording callers is what makes those faults
// auditable at all — and it is where the alert that should catch them belongs.
export const CallerImpact = z.object({
  service: z.string(),
  request_count_before: z.number().int().default(0),
  request_count_during: z.number().int().default(0),
  error_count_before: z.number().int().default(0),
  error_count_during: z.number().int().default(0),
  error_rate_before: z.number().default(0),
  error_rate_during: z.number().default(0),
  p99_latency_ms_before: z.number().default(0),
  p99_latency_ms_during: z.number().default(0),
});
export type CallerImpact = z.infer<typeof CallerImpact>;

// ── Facts recorded by 04-observe (no LLM judgment — facts only) ───
export const ObservationFacts = z.object({
  experiment_id: z.string().uuid(),
  window_start: z.string().datetime({ offset: true }),
  window_end: z.string().datetime({ offset: true }),
  impact: z.object({
    error_rate_before: z.number(),
    error_rate_during: z.number(),
    p99_latency_ms_before: z.number(),
    p99_latency_ms_during: z.number(),
    error_log_count_during: z.number().int(),
    // Raw counts behind the rates. "0.0% -> 0.0%" is ambiguous (no errors? no
    // traffic?); "31 requests, 3 error spans" is a fact the audit can reason
    // about and the remediation can size a threshold from.
    request_count_before: z.number().int().default(0),
    request_count_during: z.number().int().default(0),
    error_count_before: z.number().int().default(0),
    error_count_during: z.number().int().default(0),
    // Upstream services that call the target, from the recon topology. Empty
    // when the target has no known callers (an entry point).
    callers: z.array(CallerImpact).default([]),
    // System-wide telemetry volume, every service summed.
    //
    // Most faults move one service and leave the rest alone, so this is quiet
    // context. It exists for the one fault where it is the ONLY signal: take
    // the collector down and the application keeps serving users perfectly
    // while every service goes silent at once. There is nothing wrong to
    // measure — the measuring is what broke — so per-service impact reads as
    // "nothing happened" and only the total gives it away.
    //
    // Free to collect: 04-observe already queries trace stats unfiltered for
    // caller impact, so this is a sum over rows it has in hand, not a
    // fourth query shape.
    total_spans_before: z.number().int().default(0),
    total_spans_during: z.number().int().default(0),
    services_reporting_before: z.number().int().default(0),
    services_reporting_during: z.number().int().default(0),
  }),
  detection: z.object({
    alert_fired: z.boolean(),
    alert_name: z.string().nullable(),
    time_to_detect_s: z.number().nullable(),
    matched_expected_alert: z.boolean(),
    // Does the EXPECTED rule exist in SigNoz at all? Distinguishes "missing
    // coverage" (create the alert) from "broken coverage" (the rule exists but
    // its condition cannot see this fault — proposing it again is useless).
    // null = no expected alert named, or existence could not be determined.
    expected_alert_exists: z.boolean().nullable().default(null),
  }),
});
export type ObservationFacts = z.infer<typeof ObservationFacts>;
