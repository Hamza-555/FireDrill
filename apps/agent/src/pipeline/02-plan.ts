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
import { PlanOutput, type PlanOutput as PlanOutputT } from "@firedrill/shared";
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

  const { value: plan, usage } = await structuredLLM({
    stage: "02-plan",
    schema: PlanOutput,
    toolName: "submit_experiment_plan",
    toolDescription:
      "Submit the chaos experiments to run against the target system.",
    system: SYSTEM_PROMPT,
    user: buildUserPrompt(services as ServiceRow[], edges as EdgeRow[], stats),
    maxTokens: 4096,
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

You design fault-injection experiments. Rules you must follow:

- Only these four action types exist (the runner rejects anything else):
  - "latency": inject added response latency (params: latency_ms, optional jitter_ms)
  - "errors": force a fraction of responses to fail (params: error_rate 0..1, optional error_status_code)
  - "kill-restart": kill the container and let it restart (no extra params)
  - "cpu-stress": pin CPU (params: cpu_load_pct 10..100)
- Every experiment needs target_container (set it to the exact service name you
  are targeting) and duration_s between 5 and 300.
- For EACH experiment, state expected_detection: should an alert fire, which
  alert name would you expect, the max acceptable time-to-detect in seconds,
  and which signals (traces/logs/metrics) should reveal the fault. This is a
  hypothesis about the monitoring, and it is the most important field — we are
  auditing whether the system would actually notice this failure.
- Prefer experiments that stress dependency edges and entry points, where a
  fault has the widest blast radius.
- Design 1 to 5 experiments. Favor a small, high-signal set over volume.

Be concrete and safe: short durations, realistic fault sizes.`;

function buildUserPrompt(
  services: ServiceRow[],
  edges: EdgeRow[],
  stats: TraceStats[],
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

Services (target_container must be one of these names):
${serviceLines}

Dependencies (caller -> callee):
${edgeLines}

Design chaos experiments against this system.`;
}
