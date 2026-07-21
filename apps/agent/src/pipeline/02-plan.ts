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
  EXPERIMENT_LIBRARY,
  capabilityMap,
  isSupported,
} from "@firedrill/shared";
import { queryTraceStats, type TraceStats } from "@firedrill/signoz";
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
}

export async function runPlan(
  orgId: string,
  windowMinutes = 30,
): Promise<PlanResult> {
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

  // Live load snapshot for context (no LLM, just facts).
  const endMs = Date.now();
  const stats = await queryTraceStats({
    startMs: endMs - windowMinutes * 60_000,
    endMs,
  });

  // The capability map: which discovered services can take which fault. This
  // is the Experiment Library intersected with reality — the planner may only
  // choose from it, and we enforce that deterministically after the call.
  const discovered = (services as ServiceRow[]).map(
    (s) => s.signoz_service_name,
  );
  const capabilities = capabilityMap(discovered);

  const { value: plan, usage } = await structuredLLM({
    stage: "02-plan",
    schema: PlanOutput,
    toolName: "submit_experiment_plan",
    toolDescription:
      "Submit the chaos experiments to run against the target system.",
    system: SYSTEM_PROMPT,
    user: buildUserPrompt(
      services as ServiceRow[],
      edges as EdgeRow[],
      stats,
      capabilities,
    ),
    maxTokens: 2560,
  });

  // Plan designs many experiments in one call — an org-level cost, not tied to
  // a single experiment.
  await persistSpend(orgId, "02-plan", usage, null);

  // Map planned experiments (keyed by service name) onto real service rows and
  // persist. A hallucinated service name is dropped loudly rather than written.
  const byName = new Map(
    (services as ServiceRow[]).map((s) => [s.signoz_service_name, s]),
  );
  const experimentIds: string[] = [];

  for (const exp of plan.experiments) {
    const service = byName.get(exp.service_name);
    if (!service) {
      console.warn(
        `plan: model targeted unknown service "${exp.service_name}" — skipping`,
      );
      continue;
    }

    // Enforce the Experiment Library: even though the prompt lists only valid
    // faults, a hallucinated (service, action) pair is dropped rather than
    // dispatched to the runner, which would reject it anyway.
    if (!isSupported(exp.action_type, exp.service_name, discovered)) {
      console.warn(
        `plan: "${exp.action_type}" not supported on "${exp.service_name}" — skipping`,
      );
      continue;
    }

    const { data: inserted, error: insErr } = await supabase
      .from("experiments")
      .insert({
        org_id: orgId,
        service_id: service.id,
        hypothesis: exp.hypothesis,
        action_type: exp.action_type,
        params: exp.params,
        expected_detection: exp.expected_detection,
        status: "planned",
      })
      .select("id")
      .single();
    if (insErr) throw new Error(`plan: insert experiment failed: ${insErr.message}`);

    experimentIds.push(inserted.id);
    await logEvent(inserted.id, "planned", {
      service: exp.service_name,
      hypothesis: exp.hypothesis,
      action_type: exp.action_type,
      params: exp.params,
      expected_detection: exp.expected_detection,
      blast_radius: exp.blast_radius,
    });
  }

  return { plan, experimentIds, usage };
}

const SYSTEM_PROMPT = `You are FireDrill, a chaos engineer that red-teams a
distributed system to find resilience gaps AND gaps in its observability.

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
- Prefer experiments that stress dependency edges and entry points, where a
  fault has the widest blast radius.
- Design EXACTLY 2 experiments (add a 3rd only if a distinct, high-value blind
  spot clearly demands it). Favor a small, high-signal set over volume.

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
      `- good alert: ${t.expected_alert}`,
    ].join("\n");
  }).filter(Boolean);

  return blocks.join("\n\n");
}

function buildUserPrompt(
  services: ServiceRow[],
  edges: EdgeRow[],
  stats: TraceStats[],
  capabilities: Record<string, string[]>,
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

  return `Target system topology (discovered from traces).

Services:
${serviceLines}

Dependencies (caller -> callee):
${edgeLines}

Available experiments (choose only from these (service, fault) pairs):
${buildLibrarySection(capabilities)}

Design chaos experiments against this system.`;
}
