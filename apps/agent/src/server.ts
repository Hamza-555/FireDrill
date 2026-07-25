// FireDrill agent service.
//
// Its long-running job is the human-in-the-loop gate: watch the remediations
// table over Supabase Realtime and, the moment an operator approves one in the
// web app, apply it (create the alert in SigNoz) and record the result. The
// pipeline stages themselves (recon→audit) are driven on demand via the
// scripts/ runners; this process is what makes approvals actionable.
import "./lib/loadenv"; // must be first — populates env before otel/db evaluate
import { createServer } from "node:http";
import { initOtel } from "@firedrill/otel";
import { db, logEvent } from "./lib/db";
import { applyRemediation } from "./pipeline/06-remediate";
import { orchestrateAudit } from "./pipeline/orchestrate";
import { refreshAllOrgs } from "./lib/monitoring";
import { tickSchedules } from "./lib/scheduler";

// ── Single instance ───────────────────────────────────────────────
//
// Two agents is the single most expensive mistake you can make here: both
// subscribe to Realtime, both receive every event, and both run the WHOLE
// pipeline for one request. The atomic claims in orchestrate/06-remediate stop
// duplicate WORK, but two agents still burn double the tokens and race on
// shared state. It happens easily: `turbo run dev` already starts an agent, so
// running `pnpm --filter @firedrill/agent start` alongside it gives you two.
//
// The guard is a listening socket rather than a PID file: the OS releases the
// port when the process dies — however it dies, including SIGKILL — so there is
// no stale lock to reason about. It doubles as a health endpoint.
const PORT = Number(process.env.AGENT_PORT ?? 4200);

const health = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, pid: process.pid }));
});

// Acquire the lock BEFORE anything else — top-level await, so a second agent
// exits here rather than after it has already subscribed to Realtime and
// announced itself.
await new Promise<void>((resolve) => {
  health.once("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `\nAnother FireDrill agent is already running (port ${PORT} is taken).\n` +
          `Refusing to start a second one — two agents double-process every audit.\n\n` +
          `If you use \`turbo run dev\`, it already runs the agent; you do not need\n` +
          `\`pnpm --filter @firedrill/agent start\` as well. To free the port:\n` +
          `  npx kill-port ${PORT}     (or set AGENT_PORT to run a second deliberately)\n`,
      );
      process.exit(1);
    }
    throw err;
  });
  health.listen(PORT, "127.0.0.1", () => {
    console.log(`agent: single-instance lock held on 127.0.0.1:${PORT}`);
    resolve();
  });
});

initOtel("firedrill-agent");

const supabase = db();

// Guard against double-applying: Realtime can redeliver, and an approval may be
// written more than once. We only act on the pending→approved transition.
const inFlight = new Set<string>();

async function onApproved(remediationId: string): Promise<void> {
  if (inFlight.has(remediationId)) return;
  inFlight.add(remediationId);
  try {
    const { data: rem } = await supabase
      .from("remediations")
      .select("approval_state")
      .eq("id", remediationId)
      .single<{ approval_state: string }>();
    if (!rem || rem.approval_state !== "approved") return;

    // The timeline "approval" event is written inside applyRemediation, by
    // whichever caller wins the atomic applied_at claim — writing it here
    // doubled it whenever two agent processes or a Realtime redelivery raced.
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

// ── Abandoned-run recovery ────────────────────────────────────────
//
// A run is CLAIMED by flipping audit_runs to 'running', and the pipeline then
// lives entirely in this process's memory. If the process dies mid-run — a
// crash, a tsx-watch reload, the laptop going down — nothing ever moves that
// row again. reconcileRequested cannot help: it only looks at 'requested'.
//
// The visible symptom is an experiment frozen on "The agent is still working…"
// forever, which reads as a hung product rather than a dead process. Observed
// live: a run stopped after alert_fired and sat in `auditing` indefinitely,
// even though the audit stage itself was fine when re-run by hand.
//
// The single-instance lock is what makes this safe to automate: only one agent
// can hold the port, so any 'running' row still present when we boot belongs to
// a process that no longer exists. Fail it honestly rather than resuming —
// resuming mid-pipeline would have to guess which stage got how far, and a
// wrong guess re-injects a fault or double-counts spend. A clear failure the
// operator can re-run beats a clever recovery that lies.
const STUCK_AFTER_MS = 30 * 60_000;
const LIVE_EXPERIMENT_STATUSES = ["planned", "running", "observing", "auditing"];

async function reconcileAbandoned(): Promise<void> {
  const { data: runs, error } = await supabase
    .from("audit_runs")
    .select("id")
    .eq("status", "running");
  if (error) {
    console.error("reconcileAbandoned: query failed:", error.message);
    return;
  }

  for (const r of runs ?? []) {
    console.warn(`reconcileAbandoned: audit run ${r.id} was orphaned — failing it`);
    await supabase
      .from("audit_runs")
      .update({
        status: "failed",
        error:
          "the agent process stopped mid-run (crash or restart) — re-run the audit",
        updated_at: new Date().toISOString(),
      })
      .eq("id", r.id)
      .eq("status", "running");
    await failAbandonedExperiments({ auditRunId: r.id });
  }

  // Experiments can also be orphaned with no run behind them — the scripts/
  // entry points drive stages directly. Only touch ones old enough that no
  // pipeline could still be working on them: the longest run is minutes, so a
  // half-hour-old 'observing' row is certainly dead. Without the age check this
  // would clobber an experiment a script is legitimately running right now.
  await failAbandonedExperiments({
    startedBefore: new Date(Date.now() - STUCK_AFTER_MS).toISOString(),
  });
}

async function failAbandonedExperiments(scope: {
  auditRunId?: string;
  startedBefore?: string;
}): Promise<void> {
  let q = supabase
    .from("experiments")
    .select("id")
    .in("status", LIVE_EXPERIMENT_STATUSES);
  if (scope.auditRunId) q = q.eq("audit_run_id", scope.auditRunId);
  if (scope.startedBefore) q = q.lt("started_at", scope.startedBefore);

  const { data, error } = await q;
  if (error) {
    console.error("reconcileAbandoned: experiment query failed:", error.message);
    return;
  }

  for (const e of data ?? []) {
    const endedAt = new Date().toISOString();
    const { data: claimed } = await supabase
      .from("experiments")
      .update({ status: "failed", ended_at: endedAt })
      .eq("id", e.id)
      .in("status", LIVE_EXPERIMENT_STATUSES)
      .select("id")
      .maybeSingle();
    if (!claimed) continue; // it finished under us; leave it alone
    // A terminal timeline event too: the detail page drops its live spinner on
    // a `completed` event, so without one the row keeps animating even after
    // the status says failed.
    await logEvent(e.id, "completed", {
      ended_at: endedAt,
      ok: false,
      error: "abandoned — the agent stopped mid-run",
    });
    console.warn(`reconcileAbandoned: experiment ${e.id} marked failed`);
  }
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
// Order matters: clear orphans from the last process BEFORE picking up new
// work, so a stale 'running' row can't be mistaken for live work.
void reconcileAbandoned().then(() => {
  void reconcileApproved();
  void reconcileRequested();
});

// ── Monitoring mirror ─────────────────────────────────────────────
//
// The web cannot ask SigNoz or n8n anything — both need privileged keys — so
// the agent polls them and mirrors the answer into monitoring_state, which the
// web subscribes to over Realtime. A timer rather than a refresh button: it
// keeps the page within a minute of reality with no new endpoint, no new RLS
// write policy, and nothing for an operator to remember to click.
const MONITORING_REFRESH_MS = 60_000;
void refreshAllOrgs();
setInterval(() => void refreshAllOrgs(), MONITORING_REFRESH_MS).unref();

// ── Recurring drills ──────────────────────────────────────────────
//
// Firing a schedule INSERTs an audit_runs row, which the Realtime handler
// above already knows how to run — so a scheduled drill and a hand-clicked one
// are the same code path from that point on.
//
// The single-instance lock is what makes a plain interval safe here: only one
// agent can hold the port, so only one process is ticking. The compare-and-set
// claim inside tickSchedules covers the rest (an overlapping tick, or a second
// agent started deliberately on another port).
const SCHEDULE_TICK_MS = 30_000;
setInterval(() => {
  void tickSchedules().catch((err) => console.error("scheduler tick failed:", err));
}, SCHEDULE_TICK_MS).unref();

// Exit promptly and unconditionally on Ctrl+C.
//
// The old handler awaited removeChannel() with no bound. That is a network call
// on a socket that may already be gone, so it could hang indefinitely — the
// process ignored Ctrl+C and lived on as an orphan, which is how you end up
// with several agents quietly sharing the same Realtime feed. Unsubscribing is
// a courtesy; leaving is not optional. So: race the cleanup against a short
// timer, and let a second Ctrl+C kill it outright.
let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) {
    console.log(`\n${signal} again — exiting now.`);
    process.exit(1);
  }
  shuttingDown = true;
  console.log(`\n${signal} — shutting down…`);

  const timer = setTimeout(() => {
    console.warn("agent: cleanup timed out — exiting anyway.");
    process.exit(0);
  }, 3000);
  timer.unref();

  await Promise.race([
    Promise.allSettled([
      supabase.removeChannel(channel),
      new Promise<void>((r) => health.close(() => r())),
    ]),
    new Promise((r) => setTimeout(r, 3000)),
  ]).catch(() => {});

  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
