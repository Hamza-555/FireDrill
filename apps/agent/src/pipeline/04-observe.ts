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
  type ActiveAlert,
} from "@firedrill/signoz";
import { ObservationFacts, type ObservationFacts as ObservationFactsT } from "@firedrill/shared";
import { db, logEvent } from "../lib/db";

interface ExperimentRow {
  id: string;
  started_at: string | null;
  params: { duration_s?: number };
  expected_detection: { expected_alert_name?: string | null };
  service: { signoz_service_name: string } | null;
}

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
      "id, started_at, params, expected_detection, service:services(signoz_service_name)",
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

  // Baseline: an equal-length window immediately before injection.
  const before = await queryTraceStats(
    { startMs: startedMs - durationS * 1000, endMs: startedMs },
    serviceName,
  );

  // Poll active alerts across the window; keep the earliest firing that starts
  // at/after injection. Skipped in noWait mode (historical windows).
  let firstAlert: ActiveAlert | null = null;
  const noteAlerts = (alerts: ActiveAlert[]) => {
    for (const a of alerts) {
      const at = a.activeAtMs ?? Date.now();
      if (at < startedMs - pollIntervalMs) continue; // pre-existing firing
      if (!firstAlert || at < (firstAlert.activeAtMs ?? Infinity)) firstAlert = a;
    }
  };

  if (!opts.noWait) {
    while (Date.now() < duringEndMs) {
      noteAlerts(await listActiveAlerts().catch(() => []));
      await sleep(Math.min(pollIntervalMs, duringEndMs - Date.now()));
    }
    await sleep(settleMs); // let the tail of the window flush into SigNoz
  }
  noteAlerts(await listActiveAlerts().catch(() => []));

  // Impact during the fault.
  const during = await queryTraceStats(
    { startMs: startedMs, endMs: duringEndMs },
    serviceName,
  );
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
    },
  });

  await logEvent(experimentId, "impact_observed", { impact: facts.impact });
  if (facts.detection.alert_fired) {
    await logEvent(experimentId, "alert_fired", {
      alert_name: facts.detection.alert_name,
      time_to_detect_s: facts.detection.time_to_detect_s,
      matched_expected_alert: facts.detection.matched_expected_alert,
    });
  } else {
    await logEvent(experimentId, "alert_missed", {
      expected_alert_name: expectedAlertName,
    });
  }

  return facts;
}

function pick(stats: Array<{ service: string }>, name: string) {
  return stats.find((s) => s.service === name) as
    | { service: string; errorRate: number; p99LatencyMs: number }
    | undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}
