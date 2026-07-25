// Stage 02 — PLAN: the LLM designs chaos experiments against the topology.
//
// Input: the service catalog + dependency edges 01-recon persisted, plus a
// live snapshot of per-service load (so the model targets services that
// actually carry traffic). Output: 1-5 experiments, each with a hypothesis, a
// whitelisted chaos action, and — critically — an expected_detection: which
// alert SHOULD fire and how fast. 04-observe later checks reality against that
// expectation; that gap is the whole product.
//
// Persistence: one `experiments` row per planned experiment (status=planned)
// and one `planned` event on the timeline so the web app shows the plan
// arriving live over Realtime.
import {
  PlanOutput,
  type PlanOutput as PlanOutputT,
  type Playbook,
  type ActionType,
  EXPERIMENT_LIBRARY,
  capabilityMap,
  isSupported,
  isExplicit,
  expandPlaybook,
  checkGuardrails,
  resolveTargetServices,
  scopeToDiscovered,
} from "@firedrill/shared";
import { refreshCapabilities } from "../lib/capabilities";
import {
  queryTraceStats,
  listAlertRules,
  type TraceStats,
} from "@firedrill/signoz";
import type { LLMUsage } from "@firedrill/otel";
import { db, logEvent, persistSpend } from "../lib/db";
import { structuredLLM } from "../lib/anthropic";

interface ServiceRow {
  id: string;
  name: string;
  signoz_service_name: string;
}

interface EdgeRow {
  from_service: string;
  to_service: string;
}

export interface PlanResult {
  plan: PlanOutputT;
  experimentIds: string[];
  usage: LLMUsage;
  /** Non-fatal things the caller should surface (dropped targets, guardrails). */
  warnings: string[];
}

export interface PlanOptions {
  windowMinutes?: number;
  // Tags every experiment (and the plan's own spend) with the one-click audit
  // that produced them, so the run's report can scope to exactly this batch.
  auditRunId?: string | null;
  // Constrains (AI mode) or fully determines (explicit mode) what gets planned.
  playbook?: Playbook | null;
}

const ZERO_USAGE: LLMUsage = { tokens_in: 0, tokens_out: 0, cost_usd: 0 };

export async function runPlan(
  orgId: string,
  opts: PlanOptions = {},
): Promise<PlanResult> {
  const windowMinutes = opts.windowMinutes ?? 30;
  const auditRunId = opts.auditRunId ?? null;
  const playbook = opts.playbook ?? null;
  const supabase = db();

  const [{ data: services, error: svcErr }, { data: edges, error: edgeErr }] =
    await Promise.all([
      supabase
        .from("services")
        .select("id, name, signoz_service_name")
        .eq("org_id", orgId),
      supabase
        .from("topology_edges")
        .select("from_service, to_service")
        .eq("org_id", orgId),
    ]);
  if (svcErr) throw new Error(`plan: load services failed: ${svcErr.message}`);
  if (edgeErr) throw new Error(`plan: load edges failed: ${edgeErr.message}`);
  if (!services?.length) {
    throw new Error("plan: no services in catalog — run recon first");
  }

  const discovered = (services as ServiceRow[]).map(
    (s) => s.signoz_service_name,
  );
  const byName = new Map(
    (services as ServiceRow[]).map((s) => [s.signoz_service_name, s]),
  );

  // What the target system can actually take right now, asked of the runner
  // rather than read off a hardcoded list — so a stopped container or a flag
  // the demo no longer ships simply stops being offered. Scoped to what recon
  // discovered once here at the boundary: capability speaks Docker's names,
  // everything downstream speaks trace names and needs a services row to hang
  // an experiment on. BOTH planning paths need it, so it is fetched before the
  // explicit-playbook branch rather than inside the AI one.
  const caps = scopeToDiscovered(await refreshCapabilities(orgId), discovered);

  // ── Explicit playbook: deterministic, no LLM ────────────────────
  // The steps were authored by a human (or generated and then reviewed), so
  // there is nothing to design. Same input → same experiments, every run.
  if (playbook && isExplicit(playbook)) {
    const expansion = expandPlaybook(playbook, caps);
    const blocked = checkGuardrails(playbook, expansion);
    if (blocked) throw new Error(`plan: ${blocked}`);
    for (const w of expansion.warnings) console.warn(`plan: ${w}`);

    const experimentIds: string[] = [];
    for (const e of expansion.experiments) {
      const service = byName.get(e.service_name);
      if (!service) continue; // expansion already intersected with discovered
      experimentIds.push(
        await persistExperiment(orgId, auditRunId, service.id, {
          service_name: e.service_name,
          hypothesis: e.hypothesis,
          action_type: e.action_type,
          params: e.params as never,
          expected_detection: e.expected_detection,
          blast_radius: `Playbook step "${e.step_name}".`,
        }),
      );
    }

    return {
      plan: {
        experiments: expansion.experiments.map((e) => ({
          service_name: e.service_name,
          hypothesis: e.hypothesis,
          action_type: e.action_type,
          params: e.params as never,
          expected_detection: e.expected_detection,
          blast_radius: `Playbook step "${e.step_name}".`,
        })),
        reasoning: `Deterministic expansion of playbook "${playbook.metadata.name}" — no LLM.`,
      },
      experimentIds,
      usage: ZERO_USAGE,
      warnings: expansion.warnings,
    };
  }

  // ── AI mode: the planner designs, bounded by the playbook ───────
  // Live load snapshot for context (no LLM, just facts).
  const endMs = Date.now();
  const stats = await queryTraceStats({
    startMs: endMs - windowMinutes * 60_000,
    endMs,
  });

  // What monitoring ALREADY exists. Without this the planner invents a fresh
  // expected_alert_name every run — a name that by definition does not exist,
  // so the drill reports a blind spot, remediation creates that rule, and the
  // next run invents a different name and reports a blind spot again. Observed
  // live: three rules on `ad` ("ad-error-rate-high", "ad service error rate
  // high", "HighErrorRate-ad") from three runs of the same experiment. Showing
  // the planner the real inventory is what lets an AI-planned drill converge
  // the way an explicit playbook already does.
  const existingAlerts = await listAlertRules().catch((err) => {
    console.warn(`plan: could not list alert rules (${err.message}) — the planner will name expectations blind`);
    return [];
  });

  // The capability map: which services can take which fault. This is the
  // Experiment Library intersected with REALITY — asked of the runner rather
  // than read off a hardcoded list, so a stopped container or a flag the demo
  // no longer ships simply stops being offered. The planner may only choose
  // from it, and we enforce that deterministically after the call.
  // A playbook narrows it further: only its target services, only its allowed
  // fault types. The planner literally cannot see anything outside that box.
  const warnings: string[] = [];
  const allowedServices = playbook
    ? resolveTargetServices(playbook.spec.targets, caps)
    : caps.containers;
  if (playbook && !allowedServices.length) {
    throw new Error(
      "plan: playbook targets matched no discovered services — nothing to attack",
    );
  }
  const allowedActions: ActionType[] = playbook?.spec.plan.actions.length
    ? playbook.spec.plan.actions
    : [];

  const capabilities = narrowCapabilities(
    capabilityMap(caps),
    allowedServices,
    allowedActions,
  );
  if (!Object.values(capabilities).some((t) => t.length)) {
    throw new Error(
      "plan: the selected services and fault types have no runnable combination",
    );
  }
  const maxExperiments = playbook?.spec.plan.max_experiments ?? 2;

  const { value: plan, usage } = await structuredLLM({
    stage: "02-plan",
    schema: PlanOutput,
    toolName: "submit_experiment_plan",
    toolDescription:
      "Submit the chaos experiments to run against the target system.",
    system: systemPrompt(maxExperiments),
    user: buildUserPrompt(
      (services as ServiceRow[]).filter((s) =>
        allowedServices.includes(s.signoz_service_name),
      ),
      edges as EdgeRow[],
      stats,
      capabilities,
      existingAlerts.map((a) => a.name).filter(Boolean),
      playbook?.spec.plan.focus,
    ),
    maxTokens: 2560,
  });

  // Plan designs many experiments in one call — an org-level cost, not tied to
  // a single experiment.
  await persistSpend(orgId, "02-plan", usage, null, auditRunId);

  // Map planned experiments onto real service rows and persist. A hallucinated
  // service name — or one outside the playbook's targets — is dropped loudly
  // rather than written: the model constrains, the code enforces.
  const experimentIds: string[] = [];

  for (const exp of plan.experiments.slice(0, maxExperiments)) {
    const service = byName.get(exp.service_name);
    if (!service) {
      const m = `model targeted unknown service "${exp.service_name}" — skipped`;
      console.warn(`plan: ${m}`);
      warnings.push(m);
      continue;
    }

    // Enforce the Experiment Library: even though the prompt lists only valid
    // faults, a hallucinated (service, action) pair is dropped rather than
    // dispatched to the runner, which would reject it anyway.
    if (!isSupported(exp.action_type, exp.service_name, caps)) {
      const m = `"${exp.action_type}" not supported on "${exp.service_name}" — skipped`;
      console.warn(`plan: ${m}`);
      warnings.push(m);
      continue;
    }

    // Enforce the playbook's box independently of the prompt. The planner was
    // only shown allowed pairs; this makes ignoring that impossible, not just
    // unlikely.
    if (!allowedServices.includes(exp.service_name)) {
      const m = `"${exp.service_name}" is outside the selected services — skipped`;
      console.warn(`plan: ${m}`);
      warnings.push(m);
      continue;
    }
    if (allowedActions.length && !allowedActions.includes(exp.action_type)) {
      const m = `"${exp.action_type}" is outside the selected fault types — skipped`;
      console.warn(`plan: ${m}`);
      warnings.push(m);
      continue;
    }

    experimentIds.push(
      await persistExperiment(orgId, auditRunId, service.id, exp),
    );
  }

  return { plan, experimentIds, usage, warnings };
}

// Insert one experiment + its `planned` timeline event. Shared by the
// deterministic and AI paths so both produce identical rows and events.
async function persistExperiment(
  orgId: string,
  auditRunId: string | null,
  serviceId: string,
  exp: {
    service_name: string;
    hypothesis: string;
    action_type: ActionType;
    params: Record<string, unknown>;
    expected_detection: unknown;
    blast_radius: string;
  },
): Promise<string> {
  const { data: inserted, error: insErr } = await db()
    .from("experiments")
    .insert({
      org_id: orgId,
      audit_run_id: auditRunId,
      service_id: serviceId,
      hypothesis: exp.hypothesis,
      action_type: exp.action_type,
      params: exp.params,
      expected_detection: exp.expected_detection,
      status: "planned",
    })
    .select("id")
    .single();
  if (insErr) throw new Error(`plan: insert experiment failed: ${insErr.message}`);

  await logEvent(
    inserted.id,
    "planned",
    {
      service: exp.service_name,
      hypothesis: exp.hypothesis,
      action_type: exp.action_type,
      params: exp.params,
      expected_detection: exp.expected_detection,
      blast_radius: exp.blast_radius,
    },
    "planner",
  );
  return inserted.id;
}

// Restrict the capability map to the playbook's services and fault types. The
// planner is shown ONLY what survives, so out-of-scope options never appear.
function narrowCapabilities(
  map: Partial<Record<ActionType, string[]>>,
  allowedServices: string[],
  allowedActions: ActionType[],
): Record<ActionType, string[]> {
  const serviceSet = new Set(allowedServices);
  const out = {} as Record<ActionType, string[]>;
  for (const [action, targets] of Object.entries(map) as [ActionType, string[]][]) {
    if (allowedActions.length && !allowedActions.includes(action)) {
      out[action] = [];
      continue;
    }
    out[action] = targets.filter((t) => serviceSet.has(t));
  }
  return out;
}

const systemPrompt = (maxExperiments: number) => `You are FireDrill, a chaos
engineer that red-teams a distributed system to find resilience gaps AND gaps in
its observability.

You SELECT experiments from a fixed library of vetted fault types — you do not
invent new ones. Rules you must follow:

- Choose only (service, fault) pairs listed under "Available experiments" in the
  user message. That list is the ground truth of what can actually be run here;
  anything not listed will be rejected. Never target a service for a fault it is
  not listed under.
- Set target_container to the exact service name, and duration_s between 5 and
  300. Tune each fault's parameters within its stated limits.
- For EACH experiment, state expected_detection: should an alert fire, which
  alert name would you expect, the max acceptable time-to-detect in seconds,
  and which signals (traces/logs/metrics) should reveal the fault. This is a
  hypothesis about the monitoring, and it is the most important field — we are
  auditing whether the system would actually notice this failure. Use the
  library entry's expected signals and alert as your starting point.
- expected_alert_name MUST come from the "Alert rules already configured" list
  whenever one of those rules plausibly covers the service and fault you chose
  — copy that name EXACTLY. Do not invent a new name for coverage that already
  exists: a name nobody configured can never fire, so the drill would report a
  blind spot that is really just a naming mismatch. Only when nothing in the
  list covers the pair, invent a name in the form <service>-error-count-high
  for error/availability faults or <service>-p99-latency-high for latency and
  saturation faults, so the same gap gets the same name on every run.
- max_time_to_detect_s must be at least 300. The alert evaluator lags the data
  it evaluates by minutes, so a tighter budget fails a working alert.
- Prefer experiments that stress dependency edges and entry points, where a
  fault has the widest blast radius.
- Design AT MOST ${maxExperiments} experiment${maxExperiments === 1 ? "" : "s"}.
  Favor a small, high-signal set over volume; if one sharp experiment covers the
  risk, design one.

Be concrete and safe: short durations, realistic fault sizes. Be terse: keep
each hypothesis to ONE sentence, expected_detection.rationale to one short
sentence, and the top-level reasoning to a single sentence. No preamble.`;

function buildLibrarySection(
  capabilities: Record<string, string[]>,
): string {
  // Present each fault type as a menu line with its runnable targets. Faults
  // with no live target (nothing discovered supports them) are omitted so the
  // planner never sees an unusable option.
  const blocks = EXPERIMENT_LIBRARY.map((t) => {
    const targets = capabilities[t.action_type] ?? [];
    if (!targets.length) return null;
    return [
      `### ${t.action_type} — ${t.title}`,
      t.description,
      `- runnable targets: ${targets.join(", ")}`,
      `- default params: ${JSON.stringify(t.default_params)}`,
      `- expected signals: ${t.expected_signals.join("/")}`,
      // Where the fault is actually visible. Without this the planner writes
      // hypotheses about the target's own error rate for faults that make the
      // target stop emitting entirely — an expectation nothing can satisfy.
      `- signal lands on: ${t.signal_lands_on}${
        t.signal_lands_on === "callers"
          ? " (the target goes QUIET — do not expect its own error rate to move)"
          : t.signal_lands_on === "pipeline"
            ? " (NO service is affected — every service stays healthy and stops reporting at once. Do not expect any per-service alert; the only thing that can fire watches ingestion volume across the whole system)"
            : ""
      }`,
      `- good alert: ${t.expected_alert}`,
      // Measured behaviour beats the model's prior about what a fault "should"
      // do. This is what stops hypotheses like "injecting a 50% error rate"
      // when the flag is a boolean that yields ~4%.
      ...(t.observed_reality ? [`- MEASURED: ${t.observed_reality}`] : []),
      ...(t.high_blast_radius
        ? ["- HIGH BLAST RADIUS: only pick this if the request calls for it."]
        : []),
    ].join("\n");
  }).filter(Boolean);

  return blocks.join("\n\n");
}

function buildUserPrompt(
  services: ServiceRow[],
  edges: EdgeRow[],
  stats: TraceStats[],
  capabilities: Record<string, string[]>,
  existingAlertNames: string[],
  focus?: string,
): string {
  const inbound = new Set(edges.map((e) => e.to_service));
  const statByName = new Map(stats.map((s) => [s.service, s]));

  const serviceLines = services
    .map((s) => {
      const st = statByName.get(s.signoz_service_name);
      const entry = inbound.has(s.signoz_service_name) ? "" : " [entry point]";
      const load = st
        ? `${st.requestCount} reqs, ${(st.errorRate * 100).toFixed(1)}% errors, p99 ${st.p99LatencyMs.toFixed(0)}ms`
        : "no recent traffic";
      return `- ${s.signoz_service_name}${entry}: ${load}`;
    })
    .join("\n");

  const edgeLines = edges.length
    ? edges.map((e) => `- ${e.from_service} -> ${e.to_service}`).join("\n")
    : "- (none discovered)";

  const focusLine = focus
    ? `\nOperator focus for this run (weight it heavily): ${focus}\n`
    : "";

  const alertLines = existingAlertNames.length
    ? existingAlertNames.map((n) => `- ${n}`).join("\n")
    : "- (none configured — every fault here is currently unmonitored)";

  return `Target system topology (discovered from traces).
${focusLine}
Services:
${serviceLines}

Dependencies (caller -> callee):
${edgeLines}

Alert rules already configured in SigNoz (reuse these names exactly when one
covers the service and fault you pick):
${alertLines}

Available experiments (choose only from these (service, fault) pairs):
${buildLibrarySection(capabilities)}

Design chaos experiments against this system.`;
}
