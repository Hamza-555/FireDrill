import { z } from "zod";

export const RemediationActionType = z.enum([
  "create_alert",
  "create_dashboard",
  "config_suggestion",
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

export const RemediationPayload = z.discriminatedUnion("action", [
  CreateAlertPayload,
  CreateDashboardPayload,
  ConfigSuggestionPayload,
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
