// Stage 06 — REMEDIATE: propose fixes, and (on approval) apply them.
//
// Two halves:
//   runRemediate()     — LLM proposes fixes for the findings (create_alert etc.),
//                        persisted as remediations with approval_state=pending.
//                        This ONLY proposes; nothing touches SigNoz yet.
//   applyRemediation() — deterministic. Runs after a human approves in the web
//                        app (the agent server watches for it over Realtime),
//                        executing the fix via the SigNoz write APIs and
//                        recording the result. This is the "agent fixed your
//                        observability" payoff.
//
// The human-in-the-loop gate is deliberate: the agent never writes to SigNoz
// without an explicit approval.
import {
  RemediateOutput,
  RemediationPayload,
  CreateAlertPayload,
  CreateDashboardPayload,
  type RemediateOutput as RemediateOutputT,
} from "@firedrill/shared";
import type { RemediationAction as RemediationActionT } from "@firedrill/shared";
import { createAlertRule, createDashboard } from "@firedrill/signoz";
import type { LLMUsage } from "@firedrill/otel";
import { db, logEvent, persistSpend } from "../lib/db";
import { structuredLLM } from "../lib/anthropic";

interface FindingRow {
  id: string;
  kind: string;
  severity: string;
  title: string;
  explanation_md: string;
}

interface ExperimentRow {
  org_id: string;
  audit_run_id: string | null;
  service: { signoz_service_name: string } | null;
}

export interface RemediateResult {
  remediations: RemediateOutputT;
  remediationIds: string[];
  usage: LLMUsage;
}

export interface RemediateOptions {
  // Fix types the playbook permits. Empty/omitted = all. Enforced after the
  // LLM call so a playbook that narrows this genuinely narrows what lands in
  // the approval queue, rather than only asking the model nicely.
  allow?: RemediationActionT[];
}

// ── Propose (LLM) ─────────────────────────────────────────────────
export async function runRemediate(
  experimentId: string,
  opts: RemediateOptions = {},
): Promise<RemediateResult> {
  const supabase = db();
  const allow = opts.allow ?? [];

  const { data: exp, error: expErr } = await supabase
    .from("experiments")
    .select("org_id, audit_run_id, service:services(signoz_service_name)")
    .eq("id", experimentId)
    .single<ExperimentRow>();
  if (expErr) throw new Error(`remediate: load experiment failed: ${expErr.message}`);

  const { data: findings, error: fErr } = await supabase
    .from("findings")
    .select("id, kind, severity, title, explanation_md")
    .eq("experiment_id", experimentId)
    .order("severity");
  if (fErr) throw new Error(`remediate: load findings failed: ${fErr.message}`);
  if (!findings?.length) {
    throw new Error("remediate: no findings — run audit first");
  }

  const serviceName = exp.service?.signoz_service_name ?? "unknown";

  const { value: remediations, usage } = await structuredLLM({
    stage: "06-remediate",
    schema: RemediateOutput,
    toolName: "submit_remediations",
    toolDescription: "Submit the fixes to propose for these findings.",
    system: systemPrompt(serviceName),
    user: buildUserPrompt(serviceName, findings as FindingRow[]),
    maxTokens: 2048,
    experimentId,
  });

  await persistSpend(exp.org_id, "06-remediate", usage, experimentId, exp.audit_run_id);

  // Attach each proposal to the finding it best addresses: the highest-severity
  // observability gap if there is one, else the first finding.
  const primary = pickPrimaryFinding(findings as FindingRow[]);
  const remediationIds: string[] = [];
  for (const r of remediations.remediations) {
    if (allow.length && !allow.includes(r.action_type as RemediationActionT)) {
      console.warn(
        `remediate: "${r.action_type}" not permitted by the playbook — dropped`,
      );
      continue;
    }
    const { data: inserted, error: insErr } = await supabase
      .from("remediations")
      .insert({
        finding_id: primary.id,
        action_type: r.action_type,
        payload: r.payload,
        approval_state: "pending",
      })
      .select("id")
      .single();
    if (insErr) throw new Error(`remediate: insert failed: ${insErr.message}`);
    remediationIds.push(inserted.id);

    await logEvent(experimentId, "remediation_proposed", {
      remediation_id: inserted.id,
      action_type: r.action_type,
      summary: summarizePayload(r.payload),
      rationale: r.rationale,
    });
  }

  return { remediations, remediationIds, usage };
}

// ── Apply (deterministic, post-approval) ──────────────────────────
interface RemediationRow {
  id: string;
  action_type: string;
  payload: Record<string, unknown>;
  approval_state: string;
  finding: {
    experiment_id: string;
    experiment: { org_id: string } | null;
  } | null;
}

export async function applyRemediation(
  remediationId: string,
): Promise<{ ok: boolean; result: Record<string, unknown> }> {
  const supabase = db();

  const { data: rem, error } = await supabase
    .from("remediations")
    .select(
      "id, action_type, payload, approval_state, finding:findings(experiment_id, experiment:experiments(org_id))",
    )
    .eq("id", remediationId)
    .single<RemediationRow>();
  if (error) throw new Error(`apply: load remediation failed: ${error.message}`);

  // Only ever act on an approved remediation — the human gate.
  if (rem.approval_state !== "approved") {
    throw new Error(
      `apply: remediation ${remediationId} is "${rem.approval_state}", expected "approved"`,
    );
  }

  const experimentId = rem.finding?.experiment_id ?? null;

  try {
    const payload = RemediationPayload.parse(rem.payload);
    let result: Record<string, unknown>;

    switch (payload.action) {
      case "create_alert": {
        const created = await createAlertRule(payload as CreateAlertPayload);
        result = { signoz_rule_id: created.id, alert_name: created.name };
        break;
      }
      case "create_dashboard": {
        const created = await createDashboard(payload as CreateDashboardPayload);
        result = {
          signoz_dashboard_id: created.id,
          dashboard_title: created.title,
          url: created.url,
        };
        break;
      }
      case "config_suggestion":
        // Advisory only — nothing to execute in SigNoz.
        result = { applied: "advisory", note: payload.title };
        break;
      default:
        throw new Error(`unknown remediation action`);
    }

    await supabase
      .from("remediations")
      .update({
        approval_state: "applied",
        applied_at: new Date().toISOString(),
        result,
      })
      .eq("id", remediationId);

    if (experimentId) {
      await logEvent(experimentId, "remediation_applied", {
        remediation_id: remediationId,
        action_type: rem.action_type,
        result,
      });
    }
    return { ok: true, result };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const result = { error: message };
    await supabase
      .from("remediations")
      .update({ approval_state: "failed", result })
      .eq("id", remediationId);
    if (experimentId) {
      await logEvent(experimentId, "remediation_applied", {
        remediation_id: remediationId,
        ok: false,
        error: message,
      });
    }
    return { ok: false, result };
  }
}

function pickPrimaryFinding(findings: FindingRow[]): FindingRow {
  const order = { critical: 0, high: 1, medium: 2, low: 3 } as Record<string, number>;
  const obs = findings
    .filter((f) => f.kind === "observability_gap")
    .sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
  return obs[0] ?? findings[0];
}

function summarizePayload(payload: unknown): string {
  const p = payload as Record<string, any>;
  switch (p.action) {
    case "create_alert":
      return `${p.alert_name}: ${p.metric} ${p.operator} ${p.threshold} on ${p.service_name}`;
    case "create_dashboard":
      return `dashboard "${p.dashboard_title}" for ${p.service_name}`;
    case "config_suggestion":
      return p.title ?? "config suggestion";
    default:
      return "remediation";
  }
}

function systemPrompt(serviceName: string): string {
  return `You are FireDrill's remediation planner. For each finding — especially
observability gaps where no alert fired — propose a concrete fix.

Prefer create_alert for observability gaps. The alert payload must use one of
these supported metrics: "p99_latency_ms" (traces) or "error_log_count" (logs).
Choose a threshold that would have caught the fault we just saw but won't fire
in normal operation. Set service_name to "${serviceName}".

Use create_dashboard when the gap is one of *visibility* — the signals existed
but no one was watching them — to stand up a focused board for this service.
Each panel is { title, signal: "traces"|"logs"|"metrics", metric }. For traces
use a metric token like "p99_latency_ms" or "error_count"; for logs use
"error_log_count"; for metrics use a real metric name (e.g. "system.cpu.time").
Set service_name to "${serviceName}". 2–4 panels; pair it with the alert.

Use config_suggestion for resilience gaps you can't fix by adding monitoring
(e.g. "add a timeout + retry to this dependency").

Be terse: propose AT MOST 2 fixes total and keep each rationale to one short
sentence. No preamble.`;
}

function buildUserPrompt(serviceName: string, findings: FindingRow[]): string {
  const lines = findings
    .map(
      (f, i) =>
        `[${i + 1}] (${f.severity}) ${f.kind} — ${f.title}\n    ${f.explanation_md.split("\n")[0]}`,
    )
    .join("\n");
  return `Service under test: ${serviceName}\n\nFindings:\n${lines}\n\nPropose fixes.`;
}
