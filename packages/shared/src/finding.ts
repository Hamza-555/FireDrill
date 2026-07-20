import { z } from "zod";

export const FindingKind = z.enum(["resilience_gap", "observability_gap"]);
export type FindingKind = z.infer<typeof FindingKind>;

export const FindingSeverity = z.enum(["critical", "high", "medium", "low"]);
export type FindingSeverity = z.infer<typeof FindingSeverity>;

// Evidence links back to facts: query used, values seen, alert history.
export const FindingEvidence = z.object({
  metric_values: z.record(z.number()).optional(),
  alert_fired: z.boolean().optional(),
  time_to_detect_s: z.number().nullable().optional(),
  signoz_links: z.array(z.string()).optional(), // deep links into SigNoz UI
  notes: z.string().optional(),
});
export type FindingEvidence = z.infer<typeof FindingEvidence>;

// DB row: findings
export const Finding = z.object({
  id: z.string().uuid(),
  experiment_id: z.string().uuid(),
  kind: FindingKind,
  severity: FindingSeverity,
  title: z.string(),
  explanation_md: z.string(),
  evidence: FindingEvidence,
  created_at: z.string().datetime({ offset: true }),
});
export type Finding = z.infer<typeof Finding>;

// ── LLM structured output: audit stage (05-audit) ─────────────────
export const AuditFinding = z.object({
  kind: FindingKind,
  severity: FindingSeverity,
  title: z.string().max(120),
  explanation_md: z.string(),
  evidence: FindingEvidence,
});
export type AuditFinding = z.infer<typeof AuditFinding>;

export const AuditOutput = z.object({
  findings: z.array(AuditFinding).max(6),
  summary: z.string(),
});
export type AuditOutput = z.infer<typeof AuditOutput>;
