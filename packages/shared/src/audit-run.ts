// audit_runs — the one-click audit orchestration request (migration 0007).
// Single source of truth for the row shape shared by the agent orchestrator and
// the web CTA.
import { z } from "zod";

export const AuditRunStatus = z.enum([
  "requested",
  "running",
  "completed",
  "failed",
]);
export type AuditRunStatusT = z.infer<typeof AuditRunStatus>;

// Pipeline stages, in order. "done" is the terminal marker written alongside
// status=completed.
export const AuditRunStage = z.enum([
  "recon",
  "plan",
  "execute",
  "observe",
  "audit",
  "remediate",
  "score",
  "report",
  "done",
]);
export type AuditRunStageT = z.infer<typeof AuditRunStage>;

export const AuditRun = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  requested_by: z.string().uuid().nullable(),
  service_id: z.string().uuid().nullable(),
  status: AuditRunStatus,
  stage: z.string().nullable(),
  // The experiment the UI jumps to (the first of the batch). experiment_ids
  // holds the whole batch — a run executes them one at a time.
  experiment_id: z.string().uuid().nullable(),
  experiment_ids: z.array(z.string().uuid()).default([]),
  current_index: z.number().int().default(0),
  total_experiments: z.number().int().default(0),
  // The resolved Playbook driving this run (see ./playbook), null for an
  // unconstrained click.
  playbook: z.unknown().nullable().default(null),
  playbook_id: z.string().uuid().nullable().default(null),
  report_slug: z.string().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type AuditRunT = z.infer<typeof AuditRun>;
