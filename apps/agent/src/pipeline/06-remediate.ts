// Stage 06, remediate: propose fixes and, once approved, apply them.
//
//   runRemediate()      the LLM proposes fixes for the findings, persisted as
//                       remediations with approval_state=pending. Nothing
//                       touches SigNoz here.
//   applyRemediation()  deterministic, runs after a human approves in the web
//                       app, which the agent server sees over Realtime. Executes
//                       the fix through the SigNoz or n8n write APIs and records
//                       the result.
//
// The agent never writes to SigNoz without an explicit approval.
import {
  RemediateOutput,
  RemediationPayload,
  CreateAlertPayload,
  CreateDashboardPayload,
  CreateWatchdogPayload,
  templateForTarget,
  type ActionType,
  type RemediateOutput as RemediateOutputT,
} from "@firedrill/shared";
import type { RemediationAction as RemediationActionT } from "@firedrill/shared";
import { createAlertRule, createDashboard, listAlertRules } from "@firedrill/signoz";
import { createWatchdog, listWatchdogNames, n8nConfigured } from "@firedrill/n8n";
import type { LLMUsage } from "@firedrill/otel";
import { db, logEvent, persistSpend } from "../lib/db";
import { structuredLLM } from "../lib/anthropic";
import { scoreServices } from "../score";
import { generateReport } from "../report";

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
  params: Record<string, unknown>;
  expected_detection: Record<string, unknown>;
  action_type: string;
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
    .select(
      "org_id, audit_run_id, action_type, params, expected_detection, service:services(signoz_service_name)",
    )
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
    throw new Error("remediate: no findings, run audit first");
  }

  const serviceName = exp.service?.signoz_service_name ?? "unknown";

  // What the observation actually measured, thresholds are sized from these
  // numbers, not guessed. Read back off the timeline like 05-audit does.
  const { data: impactEvents } = await supabase
    .from("experiment_events")
    .select("body")
    .eq("experiment_id", experimentId)
    .eq("type", "impact_observed")
    .order("created_at", { ascending: false })
    .limit(1);
  const impact =
    (impactEvents?.[0]?.body as { impact?: Record<string, unknown> } | undefined)
      ?.impact ?? null;

  // Detection outcome. Without it the expectation line below claimed "did not
  // fire" purely because the rule EXISTED, observed live: the model dutifully
  // proposed "fixing" an alert that had fired, as expected, minutes earlier.
  const { data: detectionEvents } = await supabase
    .from("experiment_events")
    .select("type, body")
    .eq("experiment_id", experimentId)
    .in("type", ["alert_fired", "alert_missed"])
    .order("created_at", { ascending: false })
    .limit(1);
  const detectionEvent = detectionEvents?.[0] ?? null;
  const alertFired = detectionEvent?.type === "alert_fired";
  const timeToDetectS =
    (detectionEvent?.body as { time_to_detect_s?: number } | undefined)
      ?.time_to_detect_s ?? null;

  // What already exists in SigNoz. Without this the model re-proposes the alert
  // that was created last run, the "same fix over and over" loop.
  const existingRules = await listAlertRules().catch(() => []);
  const existingNames = new Set(existingRules.map((r) => r.name));

  // Same idea for the second write target. Non-fatal if n8n is unreachable or
  // unconfigured: worst case we propose a watchdog that turns out to exist,
  // and createWatchdog is idempotent by name anyway.
  const existingWatchdogNames = new Set(
    n8nConfigured() ? await listWatchdogNames().catch(() => []) : [],
  );

  const durationS = Number(exp.params?.duration_s) || null;

  const { value: remediations, usage } = await structuredLLM({
    stage: "06-remediate",
    schema: RemediateOutput,
    toolName: "submit_remediations",
    toolDescription: "Submit the fixes to propose for these findings.",
    system: systemPrompt(
      serviceName,
      templateForTarget(exp.action_type as ActionType, serviceName)
        ?.signal_lands_on === "pipeline",
    ),
    user: buildUserPrompt(serviceName, findings as FindingRow[], {
      impact,
      durationS,
      expected: exp.expected_detection,
      existingRuleNames: [...existingNames],
      alertFired,
      timeToDetectS,
    }),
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
        `remediate: "${r.action_type}" not permitted by the playbook, dropped`,
      );
      continue;
    }
    // Detection already worked, this fault IS covered, so another detector
    // adds noise, not coverage. The prompt says so too, but prompts are
    // guidance and convergence has to be mechanical: a run where
    // HighErrorRate-ad fired in 255s still proposed a second alert on
    // frontend, and a blackout run detected by its own watchdog in 90s still
    // proposed a second watchdog. Both are the endless-accumulation loop.
    //
    // Applies to every detector-creating action, not just alerts, scoping it
    // to create_alert is exactly how the watchdog slipped through.
    if (
      alertFired &&
      (r.action_type === "create_alert" || r.action_type === "create_watchdog")
    ) {
      const label =
        (r.payload as { alert_name?: string; watchdog_name?: string })
          .alert_name ??
        (r.payload as { watchdog_name?: string }).watchdog_name ??
        r.action_type;
      console.warn(
        `remediate: "${label}" dropped, detection already worked for this fault`,
      );
      continue;
    }

    // A watchdog that already exists is a no-op fix: approving it would create
    // a second workflow doing the identical check, or (idempotent by name)
    // silently return the first. Either way the operator is being asked to
    // approve nothing.
    if (r.action_type === "create_watchdog" && existingWatchdogNames.size) {
      const name = (r.payload as { watchdog_name?: string }).watchdog_name;
      if (name && existingWatchdogNames.has(name)) {
        console.warn(
          `remediate: watchdog "${name}" already exists in n8n, proposal dropped`,
        );
        continue;
      }
    }

    // Backstop for the prompt's "don't re-propose what exists" rule: a
    // create_alert whose name is already a rule in SigNoz is a no-op fix
    // approving it would just idempotently return the existing rule. Drop it
    // so a re-run after remediation stops proposing last run's fix again.
    if (r.action_type === "create_alert") {
      const name = (r.payload as { alert_name?: string }).alert_name;
      if (name && existingNames.has(name)) {
        console.warn(
          `remediate: alert "${name}" already exists in SigNoz, proposal dropped`,
        );
        continue;
      }
      // Rescale count thresholds from the observation window to the alert's
      // evaluation window. Non-negotiable correctness step, not a nicety.
      retargetCountThreshold(r.payload as Record<string, unknown>, impact, durationS);
      retargetVolumeThreshold(r.payload as Record<string, unknown>, impact, durationS);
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

    await logEvent(
      experimentId,
      "remediation_proposed",
      {
        remediation_id: inserted.id,
        action_type: r.action_type,
        summary: summarizePayload(r.payload),
        rationale: r.rationale,
      },
      "remediation",
    );
  }

  return { remediations, remediationIds, usage };
}

// ── Apply (deterministic, post-approval) ──────────────────────────
interface RemediationRow {
  id: string;
  action_type: string;
  payload: Record<string, unknown>;
  approval_state: string;
  approved_by: string | null;
  finding: {
    experiment_id: string;
    experiment: { org_id: string; audit_run_id: string | null } | null;
  } | null;
}

export async function applyRemediation(
  remediationId: string,
): Promise<{ ok: boolean; result: Record<string, unknown> }> {
  const supabase = db();

  const { data: rem, error } = await supabase
    .from("remediations")
    .select(
      "id, action_type, payload, approval_state, approved_by, finding:findings(experiment_id, experiment:experiments(org_id, audit_run_id))",
    )
    .eq("id", remediationId)
    .single<RemediationRow>();
  if (error) throw new Error(`apply: load remediation failed: ${error.message}`);

  // Only ever act on an approved remediation, the human gate.
  if (rem.approval_state !== "approved") {
    throw new Error(
      `apply: remediation ${remediationId} is "${rem.approval_state}", expected "approved"`,
    );
  }

  // Atomically CLAIM the apply by stamping applied_at while it is still null.
  // Two agents both receive the approval Realtime event and would each create
  // the alert/dashboard in SigNoz; this guard lets exactly one win, the other's
  // guarded UPDATE matches zero rows and it bails. Without it, an approved fix is
  // created twice (duplicate alerts, duplicate "applied" events).
  const { data: claim } = await supabase
    .from("remediations")
    .update({ applied_at: new Date().toISOString() })
    .eq("id", remediationId)
    .eq("approval_state", "approved")
    .is("applied_at", null)
    .select("id")
    .maybeSingle();
  if (!claim) {
    return {
      ok: false,
      result: { skipped: "already claimed by another agent" },
    };
  }

  const experimentId = rem.finding?.experiment_id ?? null;

  // The claim winner, and ONLY the claim winner, writes the timeline
  // "approval" event. Writing it from the Realtime handler doubled it whenever
  // two agent processes (or a redelivered event) raced: both passed a
  // check-then-insert dedupe before either had inserted. The claim above is
  // already atomic, so hanging the event off it makes exactly-once free.
  if (experimentId) {
    await logEvent(
      experimentId,
      "approval",
      { remediation_id: remediationId },
      rem.approved_by ?? "operator",
    );
  }

  try {
    const payload = RemediationPayload.parse(rem.payload);
    let result: Record<string, unknown>;

    switch (payload.action) {
      case "create_alert": {
        const created = await createAlertRule(payload as CreateAlertPayload);
        result = {
          signoz_rule_id: created.id,
          alert_name: created.name,
          ...(created.alreadyExisted ? { already_existed: true } : {}),
        };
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
      case "create_watchdog": {
        // The one fix that does not go into SigNoz. Same approval gate,
        // different system, see packages/n8n for why it has to be.
        const p = payload as CreateWatchdogPayload;
        const created = await createWatchdog({
          name: p.watchdog_name,
          description: p.description,
          lookbackMinutes: p.lookback_minutes,
          minSpans: p.min_spans,
          everyMinutes: p.every_minutes,
        });
        result = {
          n8n_workflow_id: created.id,
          watchdog_name: created.name,
          url: created.url,
          active: created.active,
          ...(created.alreadyExisted ? { already_existed: true } : {}),
        };
        break;
      }
      case "config_suggestion":
        // Advisory only, nothing to execute in SigNoz.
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
      await logEvent(
        experimentId,
        "remediation_applied",
        {
          remediation_id: remediationId,
          action_type: rem.action_type,
          result,
        },
        "remediation",
      );
    }

    // Rewrite the run's report, in place and on the same slug.
    //
    // The report was generated before this approval existed, so it says no
    // fixes were applied. That is the one claim the product is built to make,
    // and it was wrong on every shared link. Non-fatal: a failed refresh must
    // not turn a successful write to SigNoz into a failed remediation.
    const orgId = rem.finding?.experiment?.org_id;
    const auditRunId = rem.finding?.experiment?.audit_run_id;
    if (orgId && auditRunId) {
      try {
        await scoreServices(orgId);
        await generateReport(orgId, { auditRunId });
      } catch (refreshErr) {
        const m =
          refreshErr instanceof Error ? refreshErr.message : String(refreshErr);
        console.error(`apply: report refresh failed (non-fatal): ${m}`);
      }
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
      await logEvent(
        experimentId,
        "remediation_applied",
        {
          remediation_id: remediationId,
          ok: false,
          error: message,
        },
        "remediation",
      );
    }
    return { ok: false, result };
  }
}

// Caller rates, so an alert placed on a caller can be sized from the caller's
// own numbers rather than the target's.
function callerBlock(
  callers: unknown,
  perMin: (v: unknown) => string,
): string {
  const rows = Array.isArray(callers) ? callers : [];
  if (!rows.length) return "\nCallers: none known (this is an entry point).";
  const body = rows
    .map(
      (c: any) =>
        `  ${c.service}: requests ${c.request_count_before}->${c.request_count_during}, ` +
        `error spans ${c.error_count_before}->${c.error_count_during} ` +
        `(${perMin(c.error_count_during)} per 60s during)`,
    )
    .join("\n");
  return `\nCALLERS of this service, if the target went quiet and a caller errored, alert on the caller and size it from these:\n${body}`;
}

// Count metrics are totals over a window, so a threshold is only meaningful
// relative to the window it is evaluated over. The observation measured N
// errors across the whole fault (duration_s, e.g. 180s), but the alert
// evaluates over eval_window_s (60s), so a threshold read off the total is
// duration/eval times too high and the rule can never fire. Observed live:
// 14 errors over 180s produced per-minute counts of 4,4,4,2 against a
// threshold of >5, which breached in 0 of 4 windows.
//
// Rescale to the eval window and place the threshold between the baseline and
// the fault so it fires on this fault without firing on normal traffic.
// Gauges (p99 latency) are NOT rescaled, they don't accumulate.
const COUNT_METRICS = new Set(["error_count", "error_log_count"]);

function retargetCountThreshold(
  payload: Record<string, unknown>,
  impact: Record<string, unknown> | null,
  durationS: number | null,
): void {
  const metric = String(payload.metric ?? "");
  if (!COUNT_METRICS.has(metric) || !impact || !durationS) return;

  const evalWindowS = Number(payload.eval_window_s) || 60;

  // An alert may be placed on a CALLER rather than the target (kill-restart:
  // the target emits nothing, the caller errors). Size it from that service's
  // own numbers, the target's counts would be meaningless, usually zero.
  const callers = Array.isArray(impact.callers) ? (impact.callers as any[]) : [];
  const caller = callers.find((c) => c?.service === payload.service_name);
  const source = caller ?? impact;

  const during = Number(
    metric === "error_count"
      ? (source as any).error_count_during
      : impact.error_log_count_during,
  );
  const before = Number(
    metric === "error_count" ? (source as any).error_count_before : 0,
  );
  if (!Number.isFinite(during) || during <= 0) return;

  const scale = evalWindowS / durationS;
  const perWindowDuring = during * scale;
  const perWindowBefore = Number.isFinite(before) ? before * scale : 0;

  // A QUARTER of the fault rate, not half. Fault volume tracks traffic, and
  // traffic on a quiet service swings 2x between runs: observed live, a rule
  // sized to >4 off an 8.7/min run then met a 4/min run whose windows of
  // exactly 4 never breached it. Quarter absorbs that variance. Floors: at
  // least 1 (never a zero threshold), at least double the baseline (false
  // positives), and always below the fault rate itself (must actually fire).
  let target = Math.max(
    1,
    Math.ceil(perWindowBefore * 2),
    Math.floor(perWindowDuring / 4),
  );
  if (target >= perWindowDuring) target = Math.max(0, Math.ceil(perWindowDuring) - 1);

  const original = Number(payload.threshold);
  if (original === target) return;
  payload.threshold = target;
  console.warn(
    `remediate: rescaled ${metric} threshold ${original} -> ${target} ` +
      `(${during} over ${durationS}s ≈ ${perWindowDuring.toFixed(1)} per ${evalWindowS}s window)`,
  );
}

// The same window-scaling problem as retargetCountThreshold, in the opposite
// direction. A span_count alert fires when volume drops BELOW a threshold, and
// the model sizes it from total_spans_before, a total over the whole baseline
// window, not over the 60s the rule evaluates. Left alone on a 180s experiment
// that threshold is 3x too high, so the rule sits permanently firing on healthy
// traffic and detects nothing.
//
// Place it at a quarter of the normal per-window volume: low enough that
// ordinary traffic dips (and the load generator's own rhythm) never trip it,
// high enough that a pipeline outage, which takes volume to zero, always
// does. Also force it to at least 1: a threshold of "< 0" can never be true.
function retargetVolumeThreshold(
  payload: Record<string, unknown>,
  impact: Record<string, unknown> | null,
  durationS: number | null,
): void {
  if (String(payload.metric ?? "") !== "span_count" || !impact || !durationS) return;

  const evalWindowS = Number(payload.eval_window_s) || 60;
  const before = Number((impact as any).total_spans_before);
  if (!Number.isFinite(before) || before <= 0) return;

  const perWindowBefore = before * (evalWindowS / durationS);
  const target = Math.max(1, Math.floor(perWindowBefore / 4));

  const original = Number(payload.threshold);
  if (original === target) return;
  payload.threshold = target;
  console.warn(
    `remediate: rescaled span_count threshold ${original} -> ${target} ` +
      `(${before} spans over ${durationS}s ≈ ${perWindowBefore.toFixed(0)} per ${evalWindowS}s window)`,
  );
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
    case "create_watchdog":
      return (
        `watchdog "${p.watchdog_name}" in n8n: every ${p.every_minutes}m, ` +
        `alert unless ≥${p.min_spans} span(s) arrived in the last ${p.lookback_minutes}m`
      );
    default:
      return "remediation";
  }
}

function systemPrompt(serviceName: string, pipelineFault: boolean): string {
  return `You are FireDrill's remediation planner. For each finding, especially
observability gaps where no alert fired, propose a concrete fix.
${
    pipelineFault
      ? `
THIS FINDING IS A TELEMETRY BLACKOUT, AND IT CANNOT BE FIXED WITH A SIGNOZ
ALERT. Do NOT propose create_alert or create_dashboard. Propose exactly one
create_watchdog.

The reason is measured, not theoretical. When the collector dies the query
behind any rule returns no rows at all, not a low number, NO SERIES, and a
threshold rule has nothing to compare, so it never fires. Verified against this
install: a span-volume rule with operator "<" sat inactive through a 3.5-minute
total outage, both with and without "alert on absent data" enabled; the
collector's own otelcol_receiver_accepted_spans metric has matching gaps,
because it ships through the collector that died. Every in-band signal stops at
the same instant, so nothing inside the monitoring system can witness the
monitoring system failing.

Proposing an alert here would create a rule that looks like coverage, reads as
green, and can never fire, precisely the broken coverage FireDrill exists to
find. The fix has to run OUTSIDE the telemetry pipeline, and create_watchdog is
that: an n8n workflow, on its own schedule, asking SigNoz whether any spans
have arrived and failing loudly when none have.

Sizing matters and the arithmetic is unforgiving: detection latency is
lookback_minutes + every_minutes, and the lookback dominates, because a window
still containing pre-outage spans reports healthy. A 2-minute lookback
therefore CANNOT catch a 2-minute blackout. Use lookback_minutes: 1,
every_minutes: 1, min_spans: 1 unless the facts give you a reason not to, 
normal traffic puts thousands of spans in a 60s window, so a floor of 1 has
enormous headroom before ingest lag could cause a false positive.

Explain in the rationale why an in-SigNoz rule cannot substitute, the operator
is approving a fix in a second system and deserves to know why it is not just
another alert.
`
      : ""
  }

Prefer create_alert for observability gaps. Supported alert metrics:
- "error_count" (traces): count of error spans in the window. PREFER this for
  error/availability faults, every OpenTelemetry SDK marks failed spans, so it
  works for any instrumented service no matter how it logs.
- "p99_latency_ms" (traces): for latency faults.
- "error_log_count" (logs, ERROR/FATAL severity only): use ONLY if the measured
  facts show error logs actually appeared during the fault, many services log
  failures at WARN, which this alert can never see.
- "span_count" (traces) with operator "<": request VOLUME dropping. Narrow, and
  it comes with a hard limitation you must respect, it fires only while the
  series still has data points. If volume reaches exactly zero the query
  returns no rows at all, and a threshold rule with nothing to compare stays
  silent. Verified on this install, including with "alert on absent data"
  turned on. So use it for a partial slowdown, and NEVER as a way to detect
  something going completely silent, for an outage, alert on the CALLERS'
  error counts instead, which do produce data. Set service_name to "*" to watch
  volume across all services, or a service name to watch one.

Threshold sizing: COUNT metrics (error_count, error_log_count) are evaluated
over ONE eval_window_s window, NOT over the whole fault. The request gives you
the per-window rate, size the threshold against THAT number, never against the
fault total, or the rule can never fire. Set it to about a QUARTER of the
per-window fault rate (traffic varies 2x run to run on quiet services), at
least 1, and clearly above the baseline. Use eval_window_s of 60.

Rules that ALREADY EXIST are listed in the request. NEVER propose a
create_alert with one of those names. If the expected alert exists but stayed
silent, its condition cannot see this fault, propose a differently-named alert
on a signal that measurably moved, or a config_suggestion explaining precisely
how to fix the existing rule. If the drill expected an alert by name and no
such rule exists, use EXACTLY that name so the next run's expectation matches.

Set service_name to "${serviceName}".

Use create_dashboard when the gap is one of *visibility*, the signals existed
but no one was watching them, to stand up a focused board for this service.
Each panel is { title, signal: "traces"|"logs"|"metrics", metric }. For traces
use a metric token like "p99_latency_ms" or "error_count"; for logs use
"error_log_count"; for metrics use a real metric name (e.g. "system.cpu.time").
Set service_name to "${serviceName}" for the dashboard. 2-4 panels; pair it
with the alert.

Use config_suggestion for resilience gaps you can't fix by adding monitoring
(e.g. "add a timeout + retry to this dependency").

WHEN THE SIGNAL LANDED ON A CALLER, ALERT ON THE CALLER. Compare the target's
own numbers against the caller rows and put the alert wherever the movement
actually is, setting service_name to that service and saying so in the
rationale. Two common shapes:
  - the target went quiet (requests collapsing toward zero, no errors of its
    own) while a caller errored, an outage, visible only upstream;
  - the target's latency barely moved while a caller's p99 jumped, the delay
    is being served in front of it (a proxy or gateway).
An alert on a service whose numbers never move can never fire; that is the
trap this rule exists to avoid.

Be terse: propose AT MOST 2 fixes total and keep each rationale to one short
sentence. No preamble. Proposing NOTHING is a valid answer: when detection
worked and the remaining findings are minor, an empty list beats a filler fix.

Write plainly. Use ordinary punctuation only: commas, colons, semicolons and
full stops. Never use em dashes or en dashes.`;
}

interface PromptContext {
  impact: Record<string, unknown> | null;
  durationS: number | null;
  expected: Record<string, unknown>;
  existingRuleNames: string[];
  alertFired: boolean;
  timeToDetectS: number | null;
}

function buildUserPrompt(
  serviceName: string,
  findings: FindingRow[],
  ctx: PromptContext,
): string {
  const lines = findings
    .map(
      (f, i) =>
        `[${i + 1}] (${f.severity}) ${f.kind}, ${f.title}\n    ${f.explanation_md.split("\n")[0]}`,
    )
    .join("\n");

  const i = (ctx.impact ?? {}) as Record<string, any>;
  const perMin = (v: unknown) =>
    ctx.durationS && Number.isFinite(Number(v))
      ? (Number(v) * (60 / ctx.durationS)).toFixed(1)
      : "?";
  const measured = ctx.impact
    ? `Measured during the ${ctx.durationS ?? "?"}s fault (vs. equal window before):
  requests:    ${i.request_count_before ?? "?"} -> ${i.request_count_during ?? "?"}
  error spans: ${i.error_count_before ?? "?"} -> ${i.error_count_during ?? "?"} (total over the whole fault)
  p99 latency: ${i.p99_latency_ms_before ?? "?"}ms -> ${i.p99_latency_ms_during ?? "?"}ms
  error logs (ERROR/FATAL): ${i.error_log_count_during ?? "?"} (total)

PER 60s EVAL WINDOW, size count thresholds against these, not the totals:
  error spans: ${perMin(i.error_count_before)} -> ${perMin(i.error_count_during)} per 60s
  error logs:  ${perMin(i.error_log_count_during)} per 60s
${callerBlock(i.callers, perMin)}`
    : "No measured impact facts available.";

  const expectedName = ctx.expected?.expected_alert_name;
  const expectation = ctx.alertFired
    ? `DETECTION WORKED: the alert fired${ctx.timeToDetectS != null ? ` in ${ctx.timeToDetectS}s` : ""}. Do NOT propose creating, fixing, or tuning any alert, the monitoring for this fault is healthy. Only address other findings (resilience, instrumentation), or propose nothing.`
    : expectedName
      ? ctx.existingRuleNames.includes(String(expectedName))
        ? `The drill expected alert "${expectedName}", it EXISTS but did not fire. Do not propose that name again.`
        : `The drill expected alert "${expectedName}", it DOES NOT exist. If you propose a create_alert for this gap, name it exactly "${expectedName}".`
      : "The drill named no specific expected alert.";

  const rules = ctx.existingRuleNames.length
    ? ctx.existingRuleNames.map((n) => `  - ${n}`).join("\n")
    : "  (none)";

  return `Service under test: ${serviceName}

Findings:
${lines}

${measured}

${expectation}

Alert rules that ALREADY EXIST in SigNoz (never propose these names):
${rules}

Propose fixes.`;
}
