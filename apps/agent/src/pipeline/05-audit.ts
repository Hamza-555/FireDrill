// Stage 05. AUDIT: turn the observation facts into findings.
//
// This is where judgment happens. 04-observe recorded facts (impact + whether
// anything alerted); 05-audit asks the LLM to classify them into resilience
// gaps (the system handled the fault badly) and observability gaps (the fault
// was invisible to monitoring), each with a severity, a plain-English
// explanation, and evidence.
//
// The facts are read back off the timeline (the impact_observed and
// alert_fired/alert_missed events 04 wrote) plus the experiment's own
// hypothesis and expected_detection, so audit needs no direct SigNoz access.
import {
  AuditOutput,
  templateForTarget,
  type ActionType,
  type AuditOutput as AuditOutputT,
} from "@firedrill/shared";
import type { LLMUsage } from "@firedrill/otel";
import { db, logEvent, persistSpend } from "../lib/db";
import { structuredLLM } from "../lib/anthropic";

interface ExperimentRow {
  id: string;
  org_id: string;
  audit_run_id: string | null;
  hypothesis: string;
  action_type: string;
  params: Record<string, unknown>;
  expected_detection: Record<string, unknown>;
  service: { signoz_service_name: string } | null;
}

interface EventRow {
  type: string;
  body: Record<string, any>;
}

export interface AuditResult {
  audit: AuditOutputT;
  findingIds: string[];
  usage: LLMUsage;
}

export async function runAudit(experimentId: string): Promise<AuditResult> {
  const supabase = db();

  const { data: exp, error } = await supabase
    .from("experiments")
    .select(
      "id, org_id, audit_run_id, hypothesis, action_type, params, expected_detection, service:services(signoz_service_name)",
    )
    .eq("id", experimentId)
    .single<ExperimentRow>();
  if (error) throw new Error(`audit: load experiment failed: ${error.message}`);

  const { data: events } = await supabase
    .from("experiment_events")
    .select("type, body")
    .eq("experiment_id", experimentId)
    .in("type", ["impact_observed", "alert_fired", "alert_missed"])
    .order("created_at", { ascending: true });

  const facts = extractFacts((events ?? []) as EventRow[]);
  if (!facts) {
    throw new Error("audit: no observation facts on the timeline, run observe first");
  }

  await supabase
    .from("experiments")
    .update({ status: "auditing" })
    .eq("id", experimentId);

  const { value: audit, usage } = await structuredLLM({
    stage: "05-audit",
    schema: AuditOutput,
    toolName: "submit_audit",
    toolDescription:
      "Submit the findings from auditing this chaos experiment's results.",
    system: systemPrompt(
      templateForTarget(
        exp.action_type as ActionType,
        exp.service?.signoz_service_name,
      )?.signal_lands_on === "pipeline",
    ),
    user: buildUserPrompt(exp, facts),
    maxTokens: 2048,
    experimentId,
  });

  await persistSpend(exp.org_id, "05-audit", usage, experimentId, exp.audit_run_id);

  // Only a service the org actually has may be attributed. An invented name
  // would score against nothing and quietly drop the finding out of every
  // scorecard, which is worse than attributing it to the target.
  const { data: known } = await supabase
    .from("services")
    .select("signoz_service_name")
    .eq("org_id", exp.org_id);
  const knownNames = new Set(
    (known ?? []).map((s) => s.signoz_service_name as string),
  );

  const findingIds: string[] = [];
  for (const f of audit.findings) {
    const attributed =
      f.service_name && knownNames.has(f.service_name)
        ? f.service_name
        : (exp.service?.signoz_service_name ?? null);
    if (f.service_name && !knownNames.has(f.service_name)) {
      console.warn(
        `audit: finding named unknown service "${f.service_name}", attributing to the target instead`,
      );
    }

    const { data: inserted, error: insErr } = await supabase
      .from("findings")
      .insert({
        experiment_id: experimentId,
        service_name: attributed,
        kind: f.kind,
        severity: f.severity,
        title: f.title,
        explanation_md: f.explanation_md,
        evidence: f.evidence,
      })
      .select("id")
      .single();
    if (insErr) throw new Error(`audit: insert finding failed: ${insErr.message}`);
    findingIds.push(inserted.id);
  }

  await logEvent(
    experimentId,
    "audit",
    {
      summary: audit.summary,
      finding_count: audit.findings.length,
      kinds: audit.findings.map((f) => f.kind),
    },
    "auditor",
  );

  return { audit, findingIds, usage };
}

interface Facts {
  impact: Record<string, unknown>;
  detection: { alert_fired: boolean; body: Record<string, unknown> };
}

function extractFacts(events: EventRow[]): Facts | null {
  const impactEvent = [...events].reverse().find((e) => e.type === "impact_observed");
  if (!impactEvent) return null;
  const detectionEvent = [...events]
    .reverse()
    .find((e) => e.type === "alert_fired" || e.type === "alert_missed");
  return {
    impact: impactEvent.body.impact ?? impactEvent.body,
    detection: {
      alert_fired: detectionEvent?.type === "alert_fired",
      body: detectionEvent?.body ?? {},
    },
  };
}

// The caller guidance below is load-bearing for most faults and actively
// harmful for a pipeline fault, where there ARE no caller rows, so the prompt
// is built per experiment rather than being one static string.
//
// Observed live on the first collector-outage run: with `callers: []` and every
// target number zero, the model produced a confident resilience_gap citing
// "frontend logged 338 and 148 errors across the two measured runs" and
// per-service request counts for product-catalog and recommendation. None of
// those numbers existed anywhere in the facts, and there had been one run, not
// two. Told to find caller impact and given no callers, it invented some. Hence
// both the hard citation rule and the pipeline branch.
function systemPrompt(pipelineFault: boolean): string {
  return `You are FireDrill's auditor. A chaos experiment ran
against a service and we measured what happened. Classify the results into
findings.

EVERY NUMBER YOU CITE MUST APPEAR IN THE FACTS BELOW. Do not estimate, infer,
or carry over figures from other experiments. If a number you would like to
quote is not in the facts, it was not measured, say that it was not measured
rather than supplying a plausible value. A finding built on an invented number
is worse than no finding, because someone will act on it.

A number marked UNRELIABLE in the facts is the one exception in the other
direction. It was measured, and it is still wrong: chaos leaves spans that
never close, and their duration comes back as nonsense. Never quote it, never
build a finding on it, and never describe it as absurd, extreme or corrupt. If
the latency signal for a service is marked unreliable, you have no latency
measurement for that service, so say nothing about its latency at all.

Set "service_name" to the service each finding is ABOUT, which is not always
the service that was attacked. If the evidence sits on a caller, name the
caller: a gap in that caller's alerting is that caller's gap, and scoring it
against the attacked service would blame the wrong team. Use the attacked
service when the finding is about it, and only ever use a service name that
appears in the facts.

Two kinds of finding:
- "resilience_gap": the system handled the fault badly (errors spiked, latency
  blew out, no graceful degradation).
- "observability_gap": the fault was poorly observed, most importantly, NO
  ALERT FIRED when one should have, or detection was far too slow.

For each finding give a severity (critical/high/medium/low), a short title, a
plain-English explanation in markdown, and evidence (the measured numbers,
whether an alert fired, time-to-detect). Be precise and cite the actual values.

If the fault caused clear impact but no alert fired, that is at least a HIGH
observability_gap, it is the core thing we look for. If the system shrugged off
the fault and monitoring caught it, say so and produce few or no findings.

When no alert fired, the facts tell you WHICH failure it was, name it:
- expected rule DOES NOT EXIST in SigNoz -> missing coverage; the fix is to
  create the alert.
- expected rule EXISTS but never fired -> broken coverage; its condition cannot
  see this fault (wrong signal, wrong severity filter, threshold too high).
  Never claim "no alert existed" in this case, say the rule exists and why it
  likely stayed silent, citing the measured numbers.

Read the raw counts, not just the rates: "0 of 4 requests failed" is weak
evidence of anything, while "0 errors across 300 requests during a 50%%
error-injection" means the fault likely never reached the service.

${
    pipelineFault
      ? `THIS FAULT HIT THE TELEMETRY PIPELINE ITSELF, NOT A SERVICE. The
application stayed healthy throughout and every service stopped reporting at
the same moment. Judge it ONLY on the system-wide telemetry line. Specifically:
  - There are no caller rows, and there is no per-service breakdown. That is
    not missing data to be worked around, it is the finding. Do not describe
    any individual service's errors, requests or latency; none were measured.
  - The target is the collector, which emits no traces of its own, so its
    numbers are zero before AND during. That is not evidence of anything.
  - No application alert can fire in this state: there is nothing left to
    count, so every count-above rule stays silent and every dashboard reads
    green. Not noticing is the failure.
  - The only rule that can catch this watches ingestion volume itself and fires
    when volume DROPS. A resilience_gap is usually the wrong call here, the
    system was resilient; the monitoring was not.`
      : `SOME FAULTS ARE INVISIBLE ON THE SERVICE THEY HIT. Always compare the target's
numbers against the caller rows and judge impact on wherever the signal
actually landed. Two shapes to recognise:
  - Killing a container makes it stop emitting entirely: the target shows
    requests collapsing toward zero with zero errors. That is NOT "no impact",
    it is an outage, and it is visible only on the callers that errored.
  - An injected delay served by a proxy in front of the target leaves the
    target's own latency flat while the caller's p99 jumps.
In both cases monitoring that watches only the target's own error rate or
latency is the blind spot, say so, and name the service where the signal
really appeared.

WATCH THE SYSTEM-WIDE TELEMETRY LINE. One service going quiet is an outage of
that service. EVERY service going quiet at once, while nothing is reported
broken, is a telemetry-pipeline failure: the application is fine and the
monitoring has gone blind. That is the most severe observability_gap there is,
because in that state NO application alert can fire, there is nothing left to
count, and every dashboard reads as healthy. Do not describe it as "no impact"
and do not propose an application alert for it; the only rule that can catch it
watches ingestion volume itself and fires when volume DROPS.`
  }

Be terse: produce AT MOST 2 findings, keep each title under ~8 words and each
explanation to 1-2 sentences. Prefer a few sharp findings over many weak ones.

Returning ZERO findings is a valid and often correct answer. A gap means
something went wrong or went unseen. If the fault was handled and the right
alert fired in time, that is the system working, and there is nothing to
report. Never write a finding whose own text says the system behaved
correctly: every finding costs the service points, so describing a success as
a low-severity gap penalises it for working. Say nothing instead.

Write plainly. Use ordinary punctuation only: commas, colons, semicolons and
full stops. Never use em dashes or en dashes. State what was measured rather
than selling the conclusion.`;
}

function buildUserPrompt(exp: ExperimentRow, facts: Facts): string {
  const i = facts.impact as Record<string, any>;
  const d = facts.detection.body as Record<string, any>;
  const ed = exp.expected_detection as Record<string, any>;

  // How this fault is KNOWN to behave, from the library. Without it the audit
  // reasons from first principles about what a fault "should" do and reaches
  // confident wrong conclusions, observed live: it declared that a 50% error
  // injection "never reached the service" when the flag is a boolean whose
  // measured yield is ~4%, and treated a killed container's zero error rate as
  // evidence of health rather than of it having stopped emitting.
  const template = templateForTarget(
    exp.action_type as ActionType,
    exp.service?.signoz_service_name,
  );
  const mechanics = template
    ? `

BACKGROUND ON THIS CLASS OF FAULT, from earlier, unrelated runs. Use it to
interpret this experiment's numbers. Any figure appearing here is from a
DIFFERENT experiment: never repeat one as a result of this one.
  mechanism:        ${template.mechanism}
  signal lands on:  ${template.signal_lands_on}${
    template.signal_lands_on === "callers"
      ? ", the target goes QUIET by design; its own flat error rate is NOT evidence the fault failed"
      : template.signal_lands_on === "pipeline"
        ? ", the telemetry system ITSELF is the casualty. No service is broken and none can be: judge this on the system-wide totals below, never on the target's own numbers, which are empty by design"
        : ""
  }${template.observed_reality ? `\n  seen previously:  ${template.observed_reality}` : ""}

This experiment's own measurements begin below.`
    : "";

  return `Experiment
  service:        ${exp.service?.signoz_service_name ?? "unknown"}
  action:         ${exp.action_type}
  params:         ${JSON.stringify(exp.params)}
  hypothesis:     ${exp.hypothesis}
  expected alert: ${ed.should_alert ? `${ed.expected_alert_name ?? "(unnamed)"} within ${ed.max_time_to_detect_s}s` : "none expected"}${mechanics}

Measured impact
  requests:    ${num(i.request_count_before)} -> ${num(i.request_count_during)}
  error spans: ${num(i.error_count_before)} -> ${num(i.error_count_during)}
  error rate:  ${pct(i.error_rate_before)} -> ${pct(i.error_rate_during)}
  p99 latency: ${num(i.p99_latency_ms_before)}ms -> ${num(i.p99_latency_ms_during)}ms${suspectNote(i.p99_suspect)}
  error logs (ERROR/FATAL severity) during: ${i.error_log_count_during ?? 0}
${callerLines(i.callers, template?.signal_lands_on === "pipeline")}${telemetryLines(i)}
Detection
  alert fired: ${facts.detection.alert_fired ? `YES, ${d.alert_name ?? "?"} in ${d.time_to_detect_s ?? "?"}s (matched expected: ${d.matched_expected_alert ?? false})` : "NO alert fired"}
  expected rule in SigNoz: ${describeRuleExistence(d.expected_alert_exists, ed.expected_alert_name)}

Produce the findings.`;
}

// Upstream callers, so the model can see a fault that only shows one hop up.
function callerLines(callers: unknown, pipelineFault = false): string {
  const rows = Array.isArray(callers) ? callers : [];
  // Saying "entry point" about the collector invites exactly the wrong
  // reasoning: it is not an entry point, it is out of band. Nothing calls it
  // over HTTP and no per-service impact exists to be found.
  if (pipelineFault) {
    return "\nCallers of this service: not applicable, the collector is out of band, and no per-service impact was measured for this fault. Do not describe any.\n";
  }
  if (!rows.length) return "\nCallers of this service: none known (entry point).\n";
  const body = rows
    .map(
      (c: any) =>
        `  ${c.service}: requests ${c.request_count_before}->${c.request_count_during}, ` +
        `error spans ${c.error_count_before}->${c.error_count_during}, ` +
        `p99 ${num(c.p99_latency_ms_before)}ms->${num(c.p99_latency_ms_during)}ms${suspectNote(c.p99_suspect)}`,
    )
    .join("\n");
  return `\nCallers of this service (upstream impact):\n${body}\n`;
}

// Killing or freezing a container mid-request leaves spans that never close
// cleanly, and their duration comes back as nonsense. Marked rather than
// hidden: the auditor is told to cite only measured numbers, so it needs to be
// told which measured numbers are not real.
function suspectNote(suspect: unknown): string {
  return suspect === true
    ? "   <-- UNRELIABLE: broken span duration, not a real latency. Ignore it."
    : "";
}

// System-wide volume, so the model can tell one service going quiet apart from
// all of them going quiet. Only worth spending prompt tokens on when it moved:
// on a normal experiment the totals barely budge and the line is noise, but on
// a collector outage it is the entire story.
function telemetryLines(i: Record<string, any>): string {
  const before = Number(i.total_spans_before ?? 0);
  const during = Number(i.total_spans_during ?? 0);
  const svcBefore = Number(i.services_reporting_before ?? 0);
  const svcDuring = Number(i.services_reporting_during ?? 0);
  if (!before && !during) return "";

  const collapsed = before > 0 && during < before * 0.25;
  const note = collapsed
    ? "\n  NOTE: telemetry across the WHOLE system collapsed, not just the target."
    : "";
  return `\nSystem-wide telemetry (every service summed)
  total spans:        ${before} -> ${during}
  services reporting: ${svcBefore} -> ${svcDuring}${note}\n`;
}

function describeRuleExistence(
  exists: unknown,
  name: unknown,
): string {
  if (!name) return "no specific rule was expected";
  if (exists === true) return `"${name}" EXISTS but did not fire`;
  if (exists === false) return `"${name}" DOES NOT EXIST`;
  return `"${name}", existence unknown`;
}

function num(v: unknown): string {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(0) : "?";
}
function pct(v: unknown): string {
  const n = Number(v);
  return Number.isFinite(n) ? `${(n * 100).toFixed(1)}%` : "?";
}
