// FireDrill agent service.
//
// Its long-running job is the human-in-the-loop gate: watch the remediations
// table over Supabase Realtime and, the moment an operator approves one in the
// web app, apply it (create the alert in SigNoz) and record the result. The
// pipeline stages themselves (recon→audit) are driven on demand via the
// scripts/ runners; this process is what makes approvals actionable.
import "./lib/loadenv"; // must be first — populates env before otel/db evaluate
import { initOtel } from "@firedrill/otel";
import { db, logEvent } from "./lib/db";
import { applyRemediation } from "./pipeline/06-remediate";
import { orchestrateAudit } from "./pipeline/orchestrate";

initOtel("firedrill-agent");

const supabase = db();

// Guard against double-applying: Realtime can redeliver, and an approval may be
// written more than once. We only act on the pending→approved transition.
const inFlight = new Set<string>();

async function onApproved(remediationId: string): Promise<void> {
  if (inFlight.has(remediationId)) return;
  inFlight.add(remediationId);
  try {
    // Resolve the experiment for the timeline 'approval' event.
    const { data: rem } = await supabase
      .from("remediations")
      .select("approval_state, approved_by, finding:findings(experiment_id)")
      .eq("id", remediationId)
      .single<{
        approval_state: string;
        approved_by: string | null;
        finding: { experiment_id: string } | null;
      }>();
    if (!rem || rem.approval_state !== "approved") return;

    const experimentId = rem.finding?.experiment_id;
    if (experimentId) {
      await logEvent(
        experimentId,
        "approval",
        { remediation_id: remediationId },
        rem.approved_by ?? "operator",
      );
    }

    console.log(`applying approved remediation ${remediationId}…`);
    const { ok, result } = await applyRemediation(remediationId);
    console.log(`  -> ${ok ? "applied" : "FAILED"}: ${JSON.stringify(result)}`);
  } catch (err) {
    console.error(`onApproved(${remediationId}) failed:`, err);
  } finally {
    inFlight.delete(remediationId);
  }
}

// Catch-up: apply any remediation approved while this process was down. The
// approval only arrives as a live Realtime UPDATE, so without this a fix
// approved while the agent was offline would sit in 'approved' forever. Runs
// once at boot; the inFlight guard keeps it from racing a live event for the
// same row.
async function reconcileApproved(): Promise<void> {
  const { data, error } = await supabase
    .from("remediations")
    .select("id")
    .eq("approval_state", "approved");
  if (error) {
    console.error("reconcileApproved: query failed:", error.message);
    return;
  }
  if (!data?.length) return;
  console.log(
    `reconciling ${data.length} remediation(s) approved while the agent was down…`,
  );
  for (const r of data) await onApproved(r.id);
}

// ── One-click Audit orchestration ─────────────────────────────────
// The web inserts an audit_runs row (status=requested); we run the full spine
// for it. Fire-and-forget with a guard so Realtime redelivery / boot reconcile
// can't start the same run twice.
const auditInFlight = new Set<string>();
function startAudit(id: string): void {
  if (auditInFlight.has(id)) return;
  auditInFlight.add(id);
  void orchestrateAudit(id).finally(() => auditInFlight.delete(id));
}

// Catch-up for runs requested while the agent was down (INSERT arrives only as a
// live event). Same shape as reconcileApproved.
async function reconcileRequested(): Promise<void> {
  const { data, error } = await supabase
    .from("audit_runs")
    .select("id")
    .eq("status", "requested");
  if (error) {
    console.error("reconcileRequested: query failed:", error.message);
    return;
  }
  for (const r of data ?? []) startAudit(r.id);
}

const channel = supabase
  .channel("firedrill-agent")
  .on(
    "postgres_changes",
    { event: "UPDATE", schema: "public", table: "remediations" },
    (payload) => {
      const row = payload.new as { id: string; approval_state: string };
      if (row.approval_state === "approved") void onApproved(row.id);
    },
  )
  .on(
    "postgres_changes",
    { event: "INSERT", schema: "public", table: "audit_runs" },
    (payload) => {
      const row = payload.new as { id: string; status: string };
      if (row.status === "requested") startAudit(row.id);
    },
  )
  .subscribe((status) => {
    console.log(`agent: Realtime subscription ${status}`);
  });

console.log(
  "FireDrill agent running — watching for approvals + one-click audit runs.",
);
void reconcileApproved();
void reconcileRequested();

async function shutdown() {
  await supabase.removeChannel(channel);
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
