// One-click Audit orchestrator (#6 — the primary CTA).
//
// Wires the working spine into a single request. The web inserts an audit_runs
// row (status=requested, optionally carrying a Playbook); the agent server picks
// it up over Realtime and calls this, which runs recon → plan → then, for EVERY
// experiment the plan produced, execute → observe → audit → remediate(propose)
// one at a time — then scores and reports, updating audit_runs as it goes.
//
// Sequential by design, not by omission: two concurrent faults make the
// observation window uninterpretable (you cannot attribute a latency spike to
// one of two simultaneous injections) and compound blast radius.
//
// The stages already write experiment_events, so the web tells the live-timeline
// story off the first experiment. Applying the proposed fixes stays a separate
// human step (RemediationsPanel) — this orchestrates through PROPOSE, not apply.
import { db, completeExperiment } from "../lib/db";
import { runRecon } from "./01-recon";
import { runPlan } from "./02-plan";
import { runExecute } from "./03-execute";
import { runObserve } from "./04-observe";
import { runAudit } from "./05-audit";
import { runRemediate } from "./06-remediate";
import { scoreServices } from "../score";
import { generateReport } from "../report";
import { Playbook, type AuditRunStageT } from "@firedrill/shared";

interface AuditRunRow {
  id: string;
  org_id: string;
  status: string;
  playbook: unknown;
}

async function setRun(
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const { error } = await db()
    .from("audit_runs")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) console.error(`audit_runs(${id}) update failed: ${error.message}`);
}

export async function orchestrateAudit(auditRunId: string): Promise<void> {
  const supabase = db();
  const { data: run, error } = await supabase
    .from("audit_runs")
    .select("id, org_id, status, playbook")
    .eq("id", auditRunId)
    .single<AuditRunRow>();
  if (error || !run) {
    console.error(`orchestrateAudit: load run failed: ${error?.message}`);
    return;
  }
  // Fast path: already handled (or in progress) — don't even attempt the claim.
  if (run.status !== "requested") return;

  // Atomically CLAIM the run. Only the agent whose UPDATE matches status
  // 'requested' proceeds; a second agent — or a redelivered Realtime event —
  // matches zero rows and bails. The in-memory auditInFlight guard in server.ts
  // only dedupes within one process, so without this, two agents running at once
  // (a common mistake — two terminals) each run the WHOLE pipeline for one
  // request, producing duplicate experiments, findings, and applied fixes.
  const { data: claimed } = await supabase
    .from("audit_runs")
    .update({ status: "running", stage: "recon", updated_at: new Date().toISOString() })
    .eq("id", auditRunId)
    .eq("status", "requested")
    .select("id")
    .maybeSingle();
  if (!claimed) {
    console.log(`orchestrateAudit: ${auditRunId} already claimed by another agent — skipping`);
    return;
  }

  const stage = (s: AuditRunStageT) => setRun(auditRunId, { stage: s });

  // Validate the playbook here rather than trusting whatever the client wrote:
  // audit_runs.playbook is jsonb, so the DB does not enforce the shape.
  let playbook: Playbook | null = null;
  if (run.playbook) {
    const parsed = Playbook.safeParse(run.playbook);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      await setRun(auditRunId, {
        status: "failed",
        error: `invalid playbook: ${detail}`,
      });
      return;
    }
    playbook = parsed.data;
  }

  const cooldownS = playbook?.spec.execution.cooldown_s ?? 30;
  const stopOnFailure = playbook?.spec.execution.stop_on_failure ?? false;
  const shouldRemediate = playbook?.spec.remediation.propose ?? true;

  try {
    // status/stage already set to running/recon by the atomic claim above.
    await runRecon(run.org_id, 30);

    await stage("plan");
    const { experimentIds, warnings } = await runPlan(run.org_id, {
      windowMinutes: 30,
      auditRunId,
      playbook,
    });
    for (const w of warnings) console.warn(`audit run ${auditRunId}: ${w}`);
    if (!experimentIds.length) {
      throw new Error(
        warnings.length
          ? `plan produced no runnable experiments — ${warnings.join("; ")}`
          : "plan produced no runnable experiments",
      );
    }

    // Publish the batch early: experiment_id is the one the UI jumps to, the
    // rest drive the progress indicator.
    await setRun(auditRunId, {
      experiment_id: experimentIds[0],
      experiment_ids: experimentIds,
      total_experiments: experimentIds.length,
      current_index: 0,
      stage: "execute",
    });

    // ── Run each experiment to completion, in order ──────────────
    const failures: string[] = [];
    for (const [i, experimentId] of experimentIds.entries()) {
      await setRun(auditRunId, { current_index: i, stage: "execute" });
      try {
        await runExecute(experimentId);
        await stage("observe");
        await runObserve(experimentId, {});
        await stage("audit");
        const auditResult = await runAudit(experimentId);
        // A clean bill of health produces no findings — and runRemediate on an
        // empty findings list throws. Nothing to fix means skip, not fail.
        if (shouldRemediate && auditResult.findingIds.length > 0) {
          await stage("remediate");
          await runRemediate(experimentId, {
            allow: playbook?.spec.remediation.allow,
          });
        }
        // Mark it done: status → completed + a `completed` timeline event, so
        // the UI stops showing a finished experiment as still auditing.
        await completeExperiment(experimentId);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failures.push(`experiment ${i + 1}/${experimentIds.length}: ${message}`);
        console.error(`audit run ${auditRunId}: ${message}`);
        // One bad experiment shouldn't cost the whole drill — the others still
        // carry findings. stop_on_failure opts into the stricter behaviour.
        if (stopOnFailure) throw new Error(`stopped after ${message}`);
      }

      // Quiet gap so this fault's tail doesn't pollute the next one's baseline.
      const isLast = i === experimentIds.length - 1;
      if (!isLast && cooldownS > 0) {
        await sleep(cooldownS * 1000);
      }
    }

    if (failures.length === experimentIds.length) {
      throw new Error(`every experiment failed — ${failures.join(" | ")}`);
    }

    // Deterministic scoring before the report so the scorecards fill in. Never
    // fatal — a scoring hiccup shouldn't sink an otherwise-complete audit.
    await stage("score");
    try {
      await scoreServices(run.org_id);
    } catch (scoreErr) {
      const m = scoreErr instanceof Error ? scoreErr.message : String(scoreErr);
      console.error(`audit run ${auditRunId}: scoring failed (non-fatal): ${m}`);
    }

    await stage("report");
    const report = await generateReport(run.org_id, { auditRunId });

    await setRun(auditRunId, {
      status: "completed",
      stage: "done",
      current_index: experimentIds.length,
      report_slug: report.slug,
      // Partial success is still success, but say so rather than hiding it.
      error: failures.length ? `completed with ${failures.length} failed experiment(s): ${failures.join(" | ")}` : null,
    });
    console.log(
      `audit run ${auditRunId} completed — ${experimentIds.length} experiment(s), report /r/${report.slug}`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`audit run ${auditRunId} failed:`, message);
    await setRun(auditRunId, { status: "failed", error: message });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}
