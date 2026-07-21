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

const channel = supabase
  .channel("firedrill-approvals")
  .on(
    "postgres_changes",
    { event: "UPDATE", schema: "public", table: "remediations" },
    (payload) => {
      const row = payload.new as { id: string; approval_state: string };
      if (row.approval_state === "approved") void onApproved(row.id);
    },
  )
  .subscribe((status) => {
    console.log(`agent: remediation-approval subscription ${status}`);
  });

console.log("FireDrill agent running — watching for remediation approvals.");
void reconcileApproved();

async function shutdown() {
  await supabase.removeChannel(channel);
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
