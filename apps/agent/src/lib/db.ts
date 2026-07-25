// Supabase access for the agent service.
//
// The agent is the ONLY component that uses the service-role key (bypasses
// RLS). The web app always goes through the anon key + user JWT. Never import
// this module from apps/web.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ExperimentEventType } from "@firedrill/shared";
import type { LLMUsage } from "@firedrill/otel";

let client: SupabaseClient | null = null;

export function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set");
  }
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

// Append to the live timeline (experiment_events). Every pipeline stage calls
// this as it works; the web app renders these rows via Supabase Realtime, so
// an insert here IS the UI update.
//
// `actor` should be an AgentIdT from @firedrill/shared ("planner", "chaos",
// "auditor", "remediation") so the timeline can attribute each line to the
// agent that produced it — or a user identifier for human actions like
// approval. It defaults to the generic "agent" for anything the roster does
// not cover, e.g. the orchestrator's own bookkeeping events.
export async function logEvent(
  experimentId: string,
  type: ExperimentEventType,
  body: Record<string, unknown>,
  actor = "agent",
): Promise<void> {
  const { error } = await db()
    .from("experiment_events")
    .insert({ experiment_id: experimentId, type, actor, body });
  if (error) throw new Error(`logEvent(${type}) failed: ${error.message}`);
}

// Close out an experiment once its audit (and any remediation proposal) is done.
// Nothing else sets the terminal state: 03/04/05 advance status to running →
// observing → auditing, but the last stage left it at "auditing" forever, so the
// UI showed every finished experiment as still in flight. Sets the status and
// emits the `completed` timeline event that ends the live timeline.
export async function completeExperiment(experimentId: string): Promise<void> {
  const endedAt = new Date().toISOString();
  const { error } = await db()
    .from("experiments")
    .update({ status: "completed", ended_at: endedAt })
    .eq("id", experimentId);
  if (error) {
    throw new Error(`completeExperiment failed: ${error.message}`);
  }
  await logEvent(experimentId, "completed", { ended_at: endedAt });
}

// Record the cost of one LLM call. Every stage that calls structuredLLM passes
// the returned usage here, so ai_spend is the ledger behind the spend dashboard
// and the budget alert. experimentId is null for org-level calls (e.g. plan,
// which designs many experiments in one call); auditRunId is null outside a
// one-click audit. Both are carried so a run-scoped report can bill exactly the
// calls that run made — including the org-level ones with no experiment.
export async function persistSpend(
  orgId: string,
  stage: string,
  usage: LLMUsage,
  experimentId: string | null = null,
  auditRunId: string | null = null,
): Promise<void> {
  const { error } = await db().from("ai_spend").insert({
    org_id: orgId,
    experiment_id: experimentId,
    audit_run_id: auditRunId,
    stage,
    tokens_in: usage.tokens_in,
    tokens_out: usage.tokens_out,
    cost_usd: usage.cost_usd,
  });
  // Cost accounting must never break the pipeline — log and move on.
  if (error) console.error(`persistSpend(${stage}) failed: ${error.message}`);
}
