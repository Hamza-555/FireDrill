// Service scoring — turn a service's audited experiments into two 0–100 scores.
//
// DETERMINISTIC — no LLM. Like report.ts, it aggregates what the pipeline
// already produced. Findings are the audit's severity-graded verdict on what
// went wrong; detection events (alert_fired/alert_missed) prove an experiment
// actually reached measurement. So:
//
//   a service is SCORED only if ≥1 of its experiments produced a detection
//   event (observe ran and measured it). Untested services stay null — "—" in
//   the report, honestly distinct from a perfect 100.
//
//   resilience_score    = 100 − Σ severity-weight of its resilience_gap findings
//   observability_score = 100 − Σ severity-weight of its observability_gap findings
//
// This ties each score directly to the findings a viewer can see: N findings of
// these severities → this score. Runs before report.ts so the scorecards fill
// in; also runnable standalone (`pnpm --filter @firedrill/agent score`) to
// backfill scores for already-audited experiments.
import { db } from "./lib/db";

// Deduction each finding applies to its service's score, by severity. A single
// critical blind spot is a big hit; a low one is a nudge. Two criticals (80)
// still leaves a floor-clamped positive score.
const SEV_WEIGHT: Record<string, number> = {
  critical: 40,
  high: 25,
  medium: 12,
  low: 5,
};

export interface ScoreBreakdown {
  resilience_score: number;
  observability_score: number;
  resilience_gaps: number;
  observability_gaps: number;
}

// The scoring math, pure and reusable. scoreServices() runs it over ALL of a
// service's findings to persist its current score; report.ts runs it over just
// the findings that report lists, so a run-scoped report's scorecard always
// adds up against the findings printed beneath it.
export function scoreFromFindings(
  findings: { kind: string; severity: string }[],
): ScoreBreakdown {
  let resPenalty = 0;
  let obsPenalty = 0;
  let resCount = 0;
  let obsCount = 0;

  for (const f of findings) {
    const w = SEV_WEIGHT[f.severity] ?? SEV_WEIGHT.medium;
    if (f.kind === "resilience_gap") {
      resPenalty += w;
      resCount += 1;
    } else if (f.kind === "observability_gap") {
      obsPenalty += w;
      obsCount += 1;
    }
  }

  return {
    resilience_score: clamp(100 - resPenalty),
    observability_score: clamp(100 - obsPenalty),
    resilience_gaps: resCount,
    observability_gaps: obsCount,
  };
}

export interface ServiceScore {
  service_id: string;
  name: string;
  tested: boolean;
  resilience_score: number | null;
  observability_score: number | null;
  resilience_gaps: number;
  observability_gaps: number;
}

interface ServiceRow {
  id: string;
  name: string;
}
interface ExperimentRow {
  id: string;
  service_id: string;
}
interface FindingRow {
  experiment_id: string;
  kind: string;
  severity: string;
}
interface EventRow {
  experiment_id: string;
  type: string;
}

export async function scoreServices(orgId: string): Promise<ServiceScore[]> {
  const s = db();

  const { data: servicesData, error: svcErr } = await s
    .from("services")
    .select("id, name")
    .eq("org_id", orgId)
    .order("name");
  if (svcErr) throw new Error(`score: load services failed: ${svcErr.message}`);
  const services = (servicesData ?? []) as ServiceRow[];
  if (!services.length) return [];

  const { data: expData, error: expErr } = await s
    .from("experiments")
    .select("id, service_id")
    .eq("org_id", orgId);
  if (expErr) throw new Error(`score: load experiments failed: ${expErr.message}`);
  const experiments = (expData ?? []) as ExperimentRow[];
  const expToService = new Map(experiments.map((e) => [e.id, e.service_id]));
  const expIds = experiments.map((e) => e.id);

  // Findings + detection events for this org's experiments, in two queries.
  const findings = expIds.length
    ? (((await s
        .from("findings")
        .select("experiment_id, kind, severity")
        .in("experiment_id", expIds)).data ?? []) as FindingRow[])
    : [];
  const detectionEvents = expIds.length
    ? (((await s
        .from("experiment_events")
        .select("experiment_id, type")
        .in("experiment_id", expIds)
        .in("type", ["alert_fired", "alert_missed"])).data ?? []) as EventRow[])
    : [];

  // A service is "tested" once any of its experiments reached measurement.
  const testedServices = new Set<string>();
  for (const ev of detectionEvents) {
    const svc = expToService.get(ev.experiment_id);
    if (svc) testedServices.add(svc);
  }

  // Group findings by the service their experiment targeted.
  const byService = new Map<string, FindingRow[]>();
  for (const f of findings) {
    const svc = expToService.get(f.experiment_id);
    if (!svc) continue;
    const list = byService.get(svc);
    if (list) list.push(f);
    else byService.set(svc, [f]);
  }

  const results: ServiceScore[] = [];
  for (const svc of services) {
    const tested = testedServices.has(svc.id);
    const b = scoreFromFindings(byService.get(svc.id) ?? []);
    const resScore = tested ? b.resilience_score : null;
    const obsScore = tested ? b.observability_score : null;

    // Persist. Leave already-set scores untouched for untested services rather
    // than nulling them — a prior run's measurement shouldn't be erased by a
    // later run that didn't touch this service.
    if (tested) {
      const { error } = await s
        .from("services")
        .update({
          resilience_score: resScore,
          observability_score: obsScore,
        })
        .eq("id", svc.id);
      if (error) {
        console.error(`score: update ${svc.name} failed: ${error.message}`);
      }
    }

    results.push({
      service_id: svc.id,
      name: svc.name,
      tested,
      resilience_score: resScore,
      observability_score: obsScore,
      resilience_gaps: b.resilience_gaps,
      observability_gaps: b.observability_gaps,
    });
  }

  return results;
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}
