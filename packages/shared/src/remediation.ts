import { z } from "zod";

export const RemediationActionType = z.enum([
  "create_alert",
  "create_dashboard",
  "config_suggestion",
  // Writes an n8n workflow, not a SigNoz rule. It exists because there is a
  // failure SigNoz structurally cannot alert on — its own ingestion stopping,
  // where the query returns no series rather than a low value — so the fix has
  // to run outside the telemetry pipeline. Same approval gate, second target.
  "create_watchdog",
]);
export type RemediationActionType = z.infer<typeof RemediationActionType>;

export const ApprovalState = z.enum([
  "pending",
  "approved",
  "rejected",
  "applied",
  "failed",
]);
export type ApprovalState = z.infer<typeof ApprovalState>;

// Payload for create_alert — mapped onto the SigNoz alert-rule API in
// packages/signoz/alerts.ts. Keep provider-agnostic here.
export const CreateAlertPayload = z.object({
  action: z.literal("create_alert"),
  alert_name: z.string(),
  signal: z.enum(["traces", "logs", "metrics"]),
  service_name: z.string(),
  description: z.string(),
  // threshold semantics
  metric: z.string(), // e.g. "error_rate", "p99_latency_ms", "error_log_count"
  operator: z.enum([">", ">=", "<", "<="]),
  threshold: z.number(),
  eval_window_s: z.number().int().min(30).max(3600),
});
export type CreateAlertPayload = z.infer<typeof CreateAlertPayload>;

export const CreateDashboardPayload = z.object({
  action: z.literal("create_dashboard"),
  dashboard_title: z.string(),
  service_name: z.string(),
  description: z.string(),
  panels: z
    .array(
      z.object({
        title: z.string(),
        signal: z.enum(["traces", "logs", "metrics"]),
        metric: z.string(),
      }),
    )
    .min(1)
    .max(6),
});
export type CreateDashboardPayload = z.infer<typeof CreateDashboardPayload>;

export const ConfigSuggestionPayload = z.object({
  action: z.literal("config_suggestion"),
  title: z.string(),
  suggestion_md: z.string(),
});
export type ConfigSuggestionPayload = z.infer<typeof ConfigSuggestionPayload>;

// Payload for create_watchdog — an out-of-band dead-man's switch, created in
// n8n via packages/n8n. Deliberately tiny: the shape of the workflow is not
// the model's decision, only whether one is warranted and how tight it should
// be. Everything the LLM could get wrong here (node wiring, credential
// handling, the SigNoz query) is fixed in code.
export const CreateWatchdogPayload = z.object({
  action: z.literal("create_watchdog"),
  watchdog_name: z.string(),
  description: z.string(),
  // No .default() on any of these, deliberately. This schema is handed to the
  // model as a tool signature, and `.default()` makes zod's input and output
  // types diverge — which breaks the `z.ZodType<T>` inference structuredLLM
  // relies on, with an error that reads as two unrelated identical types.
  // Required fields also mean the model states its reasoning explicitly rather
  // than silently inheriting numbers nobody chose.
  //
  // How far back each check looks. Short enough to notice quickly, long enough
  // that one slow ingest cycle is not an outage.
  lookback_minutes: z.number().int().min(1).max(60),
  // Spans expected in that window. 1 is the honest floor for "anything at all
  // is still arriving"; raise it to catch partial collapse too.
  min_spans: z.number().int().min(1),
  every_minutes: z.number().int().min(1).max(60),
});
export type CreateWatchdogPayload = z.infer<typeof CreateWatchdogPayload>;

export const RemediationPayload = z.discriminatedUnion("action", [
  CreateAlertPayload,
  CreateDashboardPayload,
  ConfigSuggestionPayload,
  CreateWatchdogPayload,
]);
export type RemediationPayload = z.infer<typeof RemediationPayload>;

// DB row: remediations
export const Remediation = z.object({
  id: z.string().uuid(),
  finding_id: z.string().uuid(),
  action_type: RemediationActionType,
  payload: RemediationPayload,
  approval_state: ApprovalState,
  approved_by: z.string().uuid().nullable(),
  applied_at: z.string().datetime({ offset: true }).nullable(),
  result: z.record(z.unknown()).nullable(), // e.g. { signoz_rule_id, url }
  created_at: z.string().datetime({ offset: true }),
});
export type Remediation = z.infer<typeof Remediation>;

// ── LLM structured output: remediate stage (06-remediate) ─────────
export const RemediateOutput = z.object({
  remediations: z
    .array(
      z.object({
        action_type: RemediationActionType,
        payload: RemediationPayload,
        rationale: z.string(),
      }),
    )
    .max(4),
});
export type RemediateOutput = z.infer<typeof RemediateOutput>;
