// Structured, shareable resilience report (markdown) for one org.
//
// DETERMINISTIC — no LLM. It aggregates what the pipeline already produced
// (experiments, findings, applied remediations, detection events, AI spend) and
// renders a self-contained markdown document, then persists it as a `reports`
// row with an unguessable share_slug. The public /r/:slug page reads that slug
// with no auth (RLS: public select on reports), so the link is shareable.
//
// The headline it's built around — "attacked N times, found M blind spots,
// fixed them in SigNoz, cost $X" — is the demo's closing artifact.
//
// SCOPE: pass an auditRunId and the report describes exactly that one-click
// audit — its experiments, their findings, the fixes for those findings, the
// dollars that run spent, and scorecards for the services it actually touched.
// Without one it renders the all-time view for the org. Everything below flows
// from the scoped experiment set, so every section agrees with every other:
// the scorecard numbers add up against the findings printed under them, and the
// cost is what this run cost — not the org's lifetime bill.
import { randomBytes } from "node:crypto";
import { db } from "./lib/db";
import { scoreFromFindings } from "./score";

export interface GeneratedReport {
  id: string;
  slug: string;
  content_md: string;
}

export interface ReportOptions {
  // Scope the report to one one-click audit run. Null/omitted = all-time.
  auditRunId?: string | null;
}

// A scorecard row, computed from the findings this report lists rather than
// read off services.* — so a run report scores the run, not all of history.
interface ScorecardRow {
  name: string;
  tested: boolean;
  resilience_score: number;
  observability_score: number;
}
interface ExperimentRow {
  id: string;
  service_id: string | null;
  action_type: string;
  status: string;
  created_at: string;
  service: { name: string } | null;
}
interface FindingRow {
  id: string;
  experiment_id: string;
  kind: string;
  severity: string;
  title: string;
  explanation_md: string;
}
interface RemediationRow {
  id: string;
  action_type: string;
  approval_state: string;
  result: Record<string, unknown> | null;
}

const SEV_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const SEV_EMOJI: Record<string, string> = {
  critical: "🔴",
  high: "🟠",
  medium: "🟡",
  low: "⚪",
};

export async function generateReport(
  orgId: string,
  opts: ReportOptions = {},
): Promise<GeneratedReport> {
  const s = db();
  const auditRunId = opts.auditRunId ?? null;

  const { data: org, error: orgErr } = await s
    .from("orgs")
    .select("name")
    .eq("id", orgId)
    .single<{ name: string }>();
  if (orgErr) throw new Error(`report: load org failed: ${orgErr.message}`);

  // Both queries are org-scoped for safety, then narrowed to the run when one
  // is given. Spend carries audit_run_id directly because the plan call bills
  // to the run but to no single experiment.
  let expQuery = s
    .from("experiments")
    .select("id, service_id, action_type, status, created_at, service:services(name)")
    .eq("org_id", orgId);
  let spendQuery = s
    .from("ai_spend")
    .select("tokens_in, tokens_out, cost_usd")
    .eq("org_id", orgId);
  if (auditRunId) {
    expQuery = expQuery.eq("audit_run_id", auditRunId);
    spendQuery = spendQuery.eq("audit_run_id", auditRunId);
  }

  const [experimentsRes, spendRes] = await Promise.all([
    expQuery.order("created_at", { ascending: false }),
    spendQuery,
  ]);

  const experiments = (experimentsRes.data ?? []) as unknown as ExperimentRow[];
  const expIds = experiments.map((e) => e.id);

  // Findings + the remediations that address them + detection events, all
  // scoped to this org's experiments.
  const findings = expIds.length
    ? (((await s.from("findings").select("id, experiment_id, kind, severity, title, explanation_md").in("experiment_id", expIds)).data ?? []) as unknown as FindingRow[])
    : [];
  const findingIds = findings.map((f) => f.id);
  const remediations = findingIds.length
    ? (((await s.from("remediations").select("id, action_type, approval_state, result").in("finding_id", findingIds)).data ?? []) as unknown as RemediationRow[])
    : [];
  const detectByExp = await detectionByExperiment(expIds);

  // ── Roll-ups ────────────────────────────────────────────────────
  const blindSpots = findings.filter((f) => f.kind === "observability_gap");
  const resilienceGaps = findings.filter((f) => f.kind === "resilience_gap");
  const applied = remediations.filter((r) => r.approval_state === "applied");
  const alertsMade = applied.filter((r) => r.action_type === "create_alert").length;
  const dashboardsMade = applied.filter((r) => r.action_type === "create_dashboard").length;

  const spend = (spendRes.data ?? []) as { tokens_in: number; tokens_out: number; cost_usd: number }[];
  const totalTokens = spend.reduce((n, r) => n + (r.tokens_in ?? 0) + (r.tokens_out ?? 0), 0);
  const totalCost = spend.reduce((n, r) => n + Number(r.cost_usd ?? 0), 0);

  const content_md = renderMarkdown({
    orgName: org.name,
    scoped: auditRunId !== null,
    scorecards: buildScorecards(experiments, findings, detectByExp),
    experiments,
    findings,
    applied,
    detectByExp,
    stats: {
      experiments: experiments.length,
      blindSpots: blindSpots.length,
      resilienceGaps: resilienceGaps.length,
      appliedCount: applied.length,
      alertsMade,
      dashboardsMade,
      totalTokens,
      totalCost,
      calls: spend.length,
    },
  });

  const slug = randomBytes(6).toString("hex");
  const { data: inserted, error: insErr } = await s
    .from("reports")
    .insert({ org_id: orgId, audit_run_id: auditRunId, content_md, share_slug: slug })
    .select("id")
    .single<{ id: string }>();
  if (insErr) throw new Error(`report: insert failed: ${insErr.message}`);

  return { id: inserted.id, slug, content_md };
}

// Scorecards for the services THIS report covers, scored from the findings THIS
// report lists. Derived from the scoped experiment set, so services the run
// never touched simply don't appear (rather than padding the table with "—"),
// and the numbers reconcile with the findings section below them.
function buildScorecards(
  experiments: ExperimentRow[],
  findings: FindingRow[],
  detectByExp: Map<string, boolean>,
): ScorecardRow[] {
  const names = new Map<string, string>(); // service_id -> display name
  const expsByService = new Map<string, string[]>();
  for (const e of experiments) {
    if (!e.service_id) continue;
    names.set(e.service_id, e.service?.name ?? "—");
    const list = expsByService.get(e.service_id);
    if (list) list.push(e.id);
    else expsByService.set(e.service_id, [e.id]);
  }

  const findingsByExp = new Map<string, FindingRow[]>();
  for (const f of findings) {
    const list = findingsByExp.get(f.experiment_id);
    if (list) list.push(f);
    else findingsByExp.set(f.experiment_id, [f]);
  }

  const rows: ScorecardRow[] = [];
  for (const [serviceId, ids] of expsByService) {
    // "Tested" means observe actually measured at least one of its experiments;
    // a service whose only experiment failed to run isn't scored at 100.
    const tested = ids.some((id) => detectByExp.has(id));
    const svcFindings = ids.flatMap((id) => findingsByExp.get(id) ?? []);
    const b = scoreFromFindings(svcFindings);
    rows.push({
      name: names.get(serviceId) ?? "—",
      tested,
      resilience_score: b.resilience_score,
      observability_score: b.observability_score,
    });
  }

  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

// Map experimentId -> detected?  fired wins over missed if both present.
async function detectionByExperiment(
  expIds: string[],
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  if (!expIds.length) return out;
  const { data } = await db()
    .from("experiment_events")
    .select("experiment_id, type")
    .in("experiment_id", expIds)
    .in("type", ["alert_fired", "alert_missed"]);
  for (const ev of (data ?? []) as { experiment_id: string; type: string }[]) {
    const fired = ev.type === "alert_fired";
    if (fired || !out.has(ev.experiment_id)) out.set(ev.experiment_id, fired);
  }
  return out;
}

// ── Markdown rendering (deterministic) ──────────────────────────────
interface RenderInput {
  orgName: string;
  scoped: boolean;
  scorecards: ScorecardRow[];
  experiments: ExperimentRow[];
  findings: FindingRow[];
  applied: RemediationRow[];
  detectByExp: Map<string, boolean>;
  stats: {
    experiments: number;
    blindSpots: number;
    resilienceGaps: number;
    appliedCount: number;
    alertsMade: number;
    dashboardsMade: number;
    totalTokens: number;
    totalCost: number;
    calls: number;
  };
}

function renderMarkdown(d: RenderInput): string {
  const { stats } = d;
  const out: string[] = [];
  const p = (line = "") => out.push(line);

  p(`# FireDrill Resilience Report`);
  p(`## ${d.orgName}`);
  p(`_Generated ${new Date().toUTCString()}_`);
  p();
  // State the scope up front — a run report and an all-time report look alike
  // otherwise, and the numbers below mean different things.
  p(
    d.scoped
      ? `**Scope:** one audit run — the ${stats.experiments} experiment${plural(stats.experiments)} ` +
          `below, and only those. Costs and scores describe this run.`
      : `**Scope:** all-time — every experiment FireDrill has run for this organization.`,
  );
  p();
  p(
    `FireDrill autonomously attacked **${d.orgName}**'s infrastructure, audited ` +
      `whether your observability caught each failure, and — with human approval — ` +
      `fixed the gaps in SigNoz itself.`,
  );
  p();

  // Summary
  p(`## Summary`);
  p();
  const fixesCell =
    stats.appliedCount > 0
      ? `${stats.appliedCount} (${stats.alertsMade} alert${plural(stats.alertsMade)}, ${stats.dashboardsMade} dashboard${plural(stats.dashboardsMade)})`
      : "0";
  const costCell =
    stats.calls > 0
      ? `$${stats.totalCost.toFixed(2)} (${stats.totalTokens.toLocaleString()} tokens, ${stats.calls} call${plural(stats.calls)})`
      : "—";
  p(table(
    ["Metric", "Value"],
    [
      ["Chaos experiments run", String(stats.experiments)],
      ["Observability blind spots found", String(stats.blindSpots)],
      ["Resilience gaps found", String(stats.resilienceGaps)],
      ["Fixes applied in SigNoz", fixesCell],
      ["Agent AI cost", costCell],
    ],
  ));
  p();

  // Service scorecards
  p(`## Service scorecards`);
  p();
  if (d.scorecards.length) {
    p(table(
      ["Service", "Resilience", "Observability"],
      d.scorecards.map((sv) => [
        sv.name,
        sv.tested ? score(sv.resilience_score) : "—",
        sv.tested ? score(sv.observability_score) : "—",
      ]),
    ));
    p();
    p(
      `_Scored from the findings below${d.scoped ? " — the faults **this run** exercised" : ""}: ` +
        `100 − severity weight per gap (critical 40, high 25, medium 12, low 5). ` +
        `"—" means no experiment on that service reached measurement.${
          d.scoped
            ? " The service catalog shows each service's standing score across " +
              "every fault type tested, so it can differ where a service has " +
              "been exercised by drills beyond this one."
            : ""
        }_`,
    );
  } else {
    p(`_No services were exercised${d.scoped ? " by this run" : " yet — run recon"}._`);
  }
  p();

  // Findings
  p(`## What we found`);
  p();
  const blind = d.findings.filter((f) => f.kind === "observability_gap").sort(bySeverity);
  const res = d.findings.filter((f) => f.kind === "resilience_gap").sort(bySeverity);
  p(`### Observability blind spots`);
  p();
  if (blind.length) blind.forEach((f) => p(findingLine(f)));
  else p(`_None — every simulated failure was detected. 🎉_`);
  p();
  p(`### Resilience gaps`);
  p();
  if (res.length) res.forEach((f) => p(findingLine(f)));
  else p(`_None recorded._`);
  p();

  // Fixes applied
  p(`## Fixes applied in SigNoz`);
  p();
  if (d.applied.length) {
    d.applied.forEach((r) => p(`- ✅ ${appliedLine(r)}`));
  } else {
    p(`_No fixes have been approved and applied yet._`);
  }
  p();

  // Experiments
  p(`## Experiments`);
  p();
  if (d.experiments.length) {
    p(table(
      ["Service", "Action", "Detected?", "Status"],
      d.experiments.map((e) => [
        e.service?.name ?? "—",
        "`" + e.action_type + "`",
        detectedCell(d.detectByExp.get(e.id)),
        e.status,
      ]),
    ));
  } else {
    p(`_No experiments yet._`);
  }
  p();

  p(`---`);
  p(`_FireDrill — an AI red team for your infrastructure._`);
  return out.join("\n");
}

function bySeverity(a: FindingRow, b: FindingRow): number {
  return (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9);
}
function findingLine(f: FindingRow): string {
  const first = (f.explanation_md ?? "").split("\n")[0];
  return `- ${SEV_EMOJI[f.severity] ?? "•"} **${f.title}** _(${f.severity})_ — ${first}`;
}
function appliedLine(r: RemediationRow): string {
  const res = r.result ?? {};
  if (r.action_type === "create_alert") {
    return `Created alert **${String(res.alert_name ?? "alert")}** in SigNoz.`;
  }
  if (r.action_type === "create_dashboard") {
    const url = res.url ? ` — [open dashboard](${String(res.url)})` : "";
    return `Created dashboard **${String(res.dashboard_title ?? "dashboard")}** in SigNoz${url}.`;
  }
  return `Applied ${r.action_type}.`;
}
function detectedCell(detected: boolean | undefined): string {
  if (detected === true) return "✅ detected";
  if (detected === false) return "❌ missed";
  return "—";
}
function score(v: number | null): string {
  if (v == null) return "—";
  return `${Math.round(v)}/100`;
}
function plural(n: number): string {
  return n === 1 ? "" : "s";
}

// GitHub-flavored pipe table. Cells are emitted as-is (callers pre-escape).
function table(headers: string[], rows: string[][]): string {
  const head = `| ${headers.join(" | ")} |`;
  const sep = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.map((r) => `| ${r.join(" | ")} |`).join("\n");
  return [head, sep, body].join("\n");
}
