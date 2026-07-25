// Stage 04 — OBSERVE: measure what the fault did, and whether anything noticed.
//
// FACTS ONLY. No LLM here — 05-audit turns these facts into judgments. This
// stage records two things:
//   impact    — the target service's error rate + p99 before vs. during the
//               fault, plus error-log volume during it (the 3 typed queries).
//   detection — did an alert fire, which one, and how fast (time-to-detect).
//
// Detection works by polling SigNoz's active-alerts endpoint across the
// observation window and catching the earliest firing. With no alerts
// configured (the common case pre-remediation), this correctly reports
// alert_fired=false — which IS the observability gap the product is built to
// surface.
//
// Ingestion lag: SigNoz Cloud takes a few seconds to make spans queryable, so
// we let the window settle before reading the "during" metrics.
import {
  queryTraceStats,
  queryErrorLogCount,
  listActiveAlerts,
  listAlertRules,
  type ActiveAlert,
} from "@firedrill/signoz";
import {
  ObservationFacts,
  templateForTarget,
  type ActionType,
  type ObservationFacts as ObservationFactsT,
} from "@firedrill/shared";
import { DEFAULT_WATCHDOG, n8nConfigured, watchdogFirings } from "@firedrill/n8n";
import { db, logEvent } from "../lib/db";

interface ExperimentRow {
  id: string;
  org_id: string;
  started_at: string | null;
  action_type: string;
  params: { duration_s?: number };
  expected_detection: {
    expected_alert_name?: string | null;
    max_time_to_detect_s?: number;
  };
  service: { signoz_service_name: string } | null;
}

// Cap on how many upstream callers we record. Bounds prompt size on a hub
// service; callers are ordered by traffic so the busiest survive the cut.
const MAX_CALLERS = 4;

export interface ObserveOptions {
  pollIntervalMs?: number;
  settleMs?: number;
  // Skip live polling and read a window that's already in the past. Used for
  // testing against a historical experiment; the demo path runs live.
  noWait?: boolean;
}

export async function runObserve(
  experimentId: string,
  opts: ObserveOptions = {},
): Promise<ObservationFactsT> {
  const pollIntervalMs = opts.pollIntervalMs ?? 10_000;
  const settleMs = opts.settleMs ?? 15_000;
  const supabase = db();

  const { data: exp, error } = await supabase
    .from("experiments")
    .select(
      "id, org_id, started_at, action_type, params, expected_detection, service:services(signoz_service_name)",
    )
    .eq("id", experimentId)
    .single<ExperimentRow>();
  if (error) throw new Error(`observe: load experiment failed: ${error.message}`);
  if (!exp.started_at) throw new Error("observe: experiment has no started_at");
  if (!exp.service) throw new Error("observe: experiment has no linked service");

  const serviceName = exp.service.signoz_service_name;
  const startedMs = Date.parse(exp.started_at);
  const durationS = exp.params.duration_s ?? 60;
  const duringEndMs = startedMs + durationS * 1000;
  const expectedAlertName = exp.expected_detection.expected_alert_name ?? null;

  await supabase
    .from("experiments")
    .update({ status: "observing" })
    .eq("id", experimentId);

  // Does the expected rule even EXIST? A fact 05-audit needs: "no rule
  // configured" (missing coverage) and "rule exists but never fired" (broken
  // coverage — wrong signal/severity/threshold) are different findings with
  // different fixes. null = nothing expected, or SigNoz unreachable.
  let expectedAlertExists: boolean | null = null;
  if (expectedAlertName) {
    const rules = await listAlertRules().catch(() => null);
    expectedAlertExists = rules
      ? rules.some((r) => r.name === expectedAlertName)
      : null;
  }

  // Who calls this service? From the recon topology. Needed because a fault
  // can be invisible on the service it hits (kill a container and it stops
  // emitting entirely) while its callers light up with connection errors.
  const { data: edges } = await supabase
    .from("topology_edges")
    .select("from_service")
    .eq("org_id", exp.org_id)
    .eq("to_service", serviceName);
  const callerNames = [
    ...new Set((edges ?? []).map((e) => e.from_service as string)),
  ].filter((s) => s !== serviceName);

  // Every service name we know about, longest first. Used to work out which
  // service a firing alert is actually ABOUT — see isRelevantAlert.
  const { data: allServices } = await supabase
    .from("services")
    .select("signoz_service_name")
    .eq("org_id", exp.org_id);
  const knownServices = (allServices ?? [])
    .map((s) => s.signoz_service_name as string)
    .sort((a, b) => b.length - a.length);

  // Which service is this alert about?
  //
  // Longest match wins, and that is the whole point: "frontend-web-high-p99"
  // starts with BOTH "frontend" and "frontend-web", and picking the short one
  // would attribute a frontend-web alert to frontend. Falls back to an exact
  // label value, since a rule may be named without its service.
  const alertSubject = (a: ActiveAlert): string | null => {
    const name = a.name.toLowerCase();
    const byName = knownServices.find((s) => name.startsWith(s.toLowerCase()));
    if (byName) return byName;
    const values = new Set(Object.values(a.labels ?? {}));
    return knownServices.find((s) => values.has(s)) ?? null;
  };

  // An alert only counts as DETECTING this fault if it is plausibly about it:
  // the rule we expected, or a rule on the target or one of its callers.
  //
  // Without this, any unrelated rule that happened to be firing claimed the
  // detection. Observed live: an errors experiment on product-catalog — which
  // pushed the target's error rate to 68.8% and drove 983 error spans through
  // frontend — was recorded as "detected" by frontend-web-high-p99-latency, a
  // flapping LATENCY rule on a different service, while the p99 it watches had
  // actually gone DOWN. That turns the product's central claim (did monitoring
  // notice?) into a coin toss, and hides the real blind spot.
  // A telemetry-pipeline fault has no service to be about. The collector going
  // down leaves every service healthy and silent at once, so the only rule that
  // can catch it watches ingestion volume across the whole account — and such a
  // rule is named for the pipeline, not for a service, which means the subject
  // test below would discard the one alert that actually detected the fault.
  // For those experiments, and only those, an alert naming NO known service is
  // treated as pipeline-level and therefore relevant.
  const template = templateForTarget(exp.action_type as ActionType, serviceName);
  const pipelineFault = template?.signal_lands_on === "pipeline";

  const relevantServices = new Set([serviceName, ...callerNames]);
  const isRelevantAlert = (a: ActiveAlert): boolean => {
    if (expectedAlertName !== null && a.name === expectedAlertName) return true;
    const subject = alertSubject(a);
    if (subject === null) return pipelineFault;
    return relevantServices.has(subject);
  };

  // Baseline: an equal-length window immediately before injection. Unfiltered
  // so one query covers the target AND its callers — still Query 1 of 3, just
  // without the service predicate, rather than a query per service.
  const before = await queryTraceStats({
    startMs: startedMs - durationS * 1000,
    endMs: startedMs,
  });

  // Poll active alerts across the window; keep the earliest firing that starts
  // at/after injection. An expected-name match always outranks an unrelated
  // alert that happens to be flapping in the same window — otherwise a noisy
  // neighbour claims the detection. Skipped in noWait mode (historical windows).
  let firstAlert: ActiveAlert | null = null;
  const noteAlerts = (alerts: ActiveAlert[]) => {
    for (const a of alerts) {
      const at = a.activeAtMs ?? Date.now();
      if (at < startedMs - pollIntervalMs) continue; // pre-existing firing
      if (!isRelevantAlert(a)) continue; // about some other service entirely
      const current: ActiveAlert | null = firstAlert;
      const aMatches = expectedAlertName !== null && a.name === expectedAlertName;
      const curMatches =
        current !== null &&
        expectedAlertName !== null &&
        current.name === expectedAlertName;
      const better =
        current === null ||
        (aMatches && !curMatches) ||
        (aMatches === curMatches && at < (current.activeAtMs ?? Infinity));
      // Stamp first-seen time when the API omits activeAt, so time_to_detect
      // reads "when we saw it fire", not a bogus 0.
      if (better) firstAlert = { ...a, activeAtMs: at };
    }
  };
  const foundExpected = () =>
    firstAlert !== null &&
    expectedAlertName !== null &&
    (firstAlert as ActiveAlert).name === expectedAlertName;

  // Detection horizon. SigNoz's evaluator lags behind the data: measured live,
  // a 60s-window rule over an active fault reached `firing` 261s after
  // injection — well after fault end. Stopping the poll at fault end + settle
  // therefore misses genuinely-working alerts (they fire into an empty room a
  // minute later). So when the expected rule EXISTS, keep polling until the
  // playbook's max_time_to_detect_s budget (plus a settle margin) — bailing out
  // early the moment it fires. When it doesn't exist, nothing can fire by name:
  // keep the short window so a no-alert run doesn't idle for minutes.
  const maxTtdS = Number(exp.expected_detection.max_time_to_detect_s) || durationS;
  const detectEndMs =
    expectedAlertExists === true
      ? startedMs + Math.max(durationS, maxTtdS) * 1000 + settleMs
      : duringEndMs;

  if (!opts.noWait) {
    while (Date.now() < detectEndMs && !foundExpected()) {
      noteAlerts(await listActiveAlerts().catch(() => []));
      if (foundExpected()) break;
      await sleep(Math.min(pollIntervalMs, detectEndMs - Date.now()));
    }
    // Let the tail of the fault window flush into SigNoz before reading impact.
    const settleRemaining = duringEndMs + settleMs - Date.now();
    if (settleRemaining > 0) await sleep(settleRemaining);
  }
  noteAlerts(await listActiveAlerts().catch(() => []));

  // Detection can also arrive from OUTSIDE SigNoz.
  //
  // On a pipeline fault it has to: when ingestion stops, every SigNoz rule is
  // blind by construction (the query returns no series, so a threshold rule
  // has nothing to compare). The only thing that can notice is a watchdog
  // running outside the telemetry pipeline — which FireDrill proposes and,
  // once approved, creates in n8n. A failed watchdog execution IS the alert,
  // so read those back and let one count as detection.
  //
  // Only for pipeline faults. On an ordinary experiment a watchdog failure
  // would be unrelated noise claiming the detection, the same way a flapping
  // neighbour alert used to.
  if (pipelineFault && n8nConfigured()) {
    const fired = await firstWatchdogFiring(exp.org_id, startedMs).catch((err) => {
      console.warn(`observe: could not read watchdog executions: ${err}`);
      return null;
    });
    // An in-SigNoz alert, if one somehow fired, still outranks this: it is the
    // more specific claim. The watchdog is the fallback that makes the
    // undetectable detectable.
    if (fired && firstAlert === null) {
      firstAlert = {
        name: fired.name,
        state: "firing",
        activeAtMs: fired.startedAt,
        labels: { source: "n8n-watchdog", detected_outside_signoz: "true" },
      };
    }
  }

  // Impact during the fault.
  const during = await queryTraceStats({ startMs: startedMs, endMs: duringEndMs });
  const errorLogCount = await queryErrorLogCount(
    { startMs: startedMs, endMs: duringEndMs },
    serviceName,
  );

  const facts = ObservationFacts.parse({
    experiment_id: experimentId,
    window_start: new Date(startedMs).toISOString(),
    window_end: new Date(duringEndMs).toISOString(),
    impact: {
      error_rate_before: pick(before, serviceName)?.errorRate ?? 0,
      error_rate_during: pick(during, serviceName)?.errorRate ?? 0,
      p99_latency_ms_before: pick(before, serviceName)?.p99LatencyMs ?? 0,
      p99_latency_ms_during: pick(during, serviceName)?.p99LatencyMs ?? 0,
      error_log_count_during: errorLogCount,
      callers: callerImpact(callerNames, before, during),
      request_count_before: pick(before, serviceName)?.requestCount ?? 0,
      request_count_during: pick(during, serviceName)?.requestCount ?? 0,
      error_count_before: pick(before, serviceName)?.errorCount ?? 0,
      error_count_during: pick(during, serviceName)?.errorCount ?? 0,
      // System-wide volume. `before`/`during` are already unfiltered, so this
      // is a sum over rows we hold — see the note on ObservationFacts for why
      // a collector outage is invisible without it.
      total_spans_before: totalSpans(before),
      total_spans_during: totalSpans(during),
      services_reporting_before: reportingServices(before),
      services_reporting_during: reportingServices(during),
    },
    detection: {
      alert_fired: firstAlert !== null,
      alert_name: firstAlert ? (firstAlert as ActiveAlert).name : null,
      time_to_detect_s: firstAlert
        ? Math.max(
            0,
            Math.round((((firstAlert as ActiveAlert).activeAtMs ?? startedMs) - startedMs) / 1000),
          )
        : null,
      matched_expected_alert:
        firstAlert !== null &&
        expectedAlertName !== null &&
        (firstAlert as ActiveAlert).name === expectedAlertName,
      expected_alert_exists: expectedAlertExists,
    },
  });

  await logEvent(
    experimentId,
    "impact_observed",
    { impact: facts.impact },
    "auditor",
  );
  if (facts.detection.alert_fired) {
    await logEvent(
      experimentId,
      "alert_fired",
      {
        alert_name: facts.detection.alert_name,
        time_to_detect_s: facts.detection.time_to_detect_s,
        matched_expected_alert: facts.detection.matched_expected_alert,
      },
      "auditor",
    );
  } else {
    await logEvent(
      experimentId,
      "alert_missed",
      {
        expected_alert_name: expectedAlertName,
        expected_alert_exists: expectedAlertExists,
      },
      "auditor",
    );
  }

  return facts;
}

// Build the per-caller before/during rows, busiest first, capped. Callers with
// no traffic in either window are dropped — they add prompt noise, not signal.
function callerImpact(
  names: string[],
  before: Array<{ service: string }>,
  during: Array<{ service: string }>,
) {
  return names
    .map((service) => {
      const b = pick(before, service);
      const d = pick(during, service);
      return {
        service,
        request_count_before: b?.requestCount ?? 0,
        request_count_during: d?.requestCount ?? 0,
        error_count_before: b?.errorCount ?? 0,
        error_count_during: d?.errorCount ?? 0,
        error_rate_before: b?.errorRate ?? 0,
        error_rate_during: d?.errorRate ?? 0,
        p99_latency_ms_before: b?.p99LatencyMs ?? 0,
        p99_latency_ms_during: d?.p99LatencyMs ?? 0,
      };
    })
    .filter((c) => c.request_count_before > 0 || c.request_count_during > 0)
    .sort((a, b) => b.request_count_during - a.request_count_during)
    .slice(0, MAX_CALLERS);
}

function pick(stats: Array<{ service: string }>, name: string) {
  return stats.find((s) => s.service === name) as
    | {
        service: string;
        requestCount: number;
        errorCount: number;
        errorRate: number;
        p99LatencyMs: number;
      }
    | undefined;
}

// The earliest watchdog failure at or after the injection, if any.
//
// Executions that predate the fault are ignored for the same reason
// pre-existing firing alerts are: a watchdog that was already unhappy tells us
// nothing about the fault we just injected.
//
// Which workflows to look at comes from the DATABASE, not from a name we hope
// matches. The Remediation Agent names each watchdog itself — the first real
// one came out as "telemetry-ingestion-heartbeat", not the library default —
// so looking it up by the default name found nothing and the run would have
// missed a detection it had itself created one drill earlier. Every applied
// create_watchdog records its n8n workflow id in `result`; that is the
// authoritative list.
async function firstWatchdogFiring(
  orgId: string,
  sinceMs: number,
): Promise<{ name: string; startedAt: number } | null> {
  const { data, error } = await db()
    .from("remediations")
    .select("payload, result, finding:findings(experiment:experiments(org_id))")
    .eq("action_type", "create_watchdog")
    .eq("approval_state", "applied");
  if (error) throw new Error(error.message);

  const mine = (data ?? []).filter(
    (r) => (r as any).finding?.experiment?.org_id === orgId,
  );

  let earliest: { name: string; startedAt: number } | null = null;
  for (const r of mine) {
    const workflowId = (r as any).result?.n8n_workflow_id;
    if (!workflowId) continue;
    const name =
      (r as any).payload?.watchdog_name ?? DEFAULT_WATCHDOG.name;
    const firings = await watchdogFirings(String(workflowId), sinceMs).catch(
      () => [],
    );
    if (!firings.length) continue;
    if (!earliest || firings[0].startedAt < earliest.startedAt) {
      earliest = { name: String(name), startedAt: firings[0].startedAt };
    }
  }
  return earliest;
}

// Total spans across every reporting service in the window.
function totalSpans(stats: Array<{ requestCount: number }>): number {
  return Math.round(stats.reduce((n, s) => n + (s.requestCount || 0), 0));
}

// How many services reported ANY span. A service with zero spans does not come
// back as a zero row — it simply is not in the result — so this is a count of
// rows with traffic, which is exactly "who is still talking to us".
function reportingServices(stats: Array<{ requestCount: number }>): number {
  return stats.filter((s) => (s.requestCount || 0) > 0).length;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}
