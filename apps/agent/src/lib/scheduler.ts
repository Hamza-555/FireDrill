// Recurring drills.
//
// The scheduler lives in the agent, not in n8n, and that is a deliberate call
// worth recording. n8n is already the out-of-band watchdog, and it earns that
// job: a detector for telemetry failure has to survive the telemetry pipeline
// dying, so it must live outside. Scheduling has no such requirement. Putting
// it in n8n would mean handing n8n either a Supabase service-role key or a
// public agent endpoint — a new credential surface for something `setInterval`
// already does — and it would stop working the moment n8n was down, which is
// precisely when you would want a drill to tell you something. Each system
// does what only it can do.
//
// Firing a schedule INSERTs an audit_runs row: the exact row the one-click
// button writes. So a scheduled drill and a manual one share one orchestrator,
// one timeline, one report path. There is no second execution engine here, and
// that is the whole design.
import { Playbook } from "@firedrill/shared";
import { db } from "./db";

interface ScheduleRow {
  id: string;
  org_id: string;
  name: string;
  playbook: unknown;
  interval_minutes: number;
  next_run_at: string;
}

// Statuses that mean a drill is already in progress for this org.
const LIVE_RUN_STATUSES = ["requested", "running"];

/**
 * Advance a due time by whole intervals until it is in the future.
 *
 * Stepping from the PREVIOUS due time rather than from `now` is what keeps a
 * nightly drill at 02:00 instead of drifting a few minutes later every night.
 * The loop matters for downtime: if the agent was off for two days, a daily
 * schedule should resume at tomorrow's 02:00, not fire twice in a row catching
 * up on history nobody wants re-run.
 */
export function nextDueAfter(
  previousDue: Date,
  intervalMinutes: number,
  now: Date = new Date(),
): Date {
  const step = Math.max(5, intervalMinutes) * 60_000;
  let next = previousDue.getTime();
  if (next <= now.getTime()) {
    const missed = Math.ceil((now.getTime() - next) / step);
    next += missed * step;
  }
  // Guard the exact-boundary case, where `missed` rounds to landing on `now`.
  if (next <= now.getTime()) next += step;
  return new Date(next);
}

/**
 * Fire every schedule that is due.
 *
 * Called on a timer by the agent server. Safe to call concurrently with
 * itself: the claim below is a compare-and-set on next_run_at, so only one
 * caller can advance a given schedule.
 */
export async function tickSchedules(now: Date = new Date()): Promise<number> {
  const supabase = db();

  const { data: due, error } = await supabase
    .from("schedules")
    .select("id, org_id, name, playbook, interval_minutes, next_run_at")
    .eq("enabled", true)
    .lte("next_run_at", now.toISOString());
  if (error) {
    console.error(`scheduler: due query failed: ${error.message}`);
    return 0;
  }
  if (!due?.length) return 0;

  let fired = 0;
  for (const s of due as ScheduleRow[]) {
    const advanced = nextDueAfter(new Date(s.next_run_at), s.interval_minutes, now);

    // Claim by compare-and-set on the due time we read. Whoever wins moves the
    // schedule forward; a loser matches zero rows and moves on. This is the
    // same shape as the audit_runs claim, and it is what makes a second agent
    // (or an overlapping tick) harmless.
    const { data: claimed } = await supabase
      .from("schedules")
      .update({
        next_run_at: advanced.toISOString(),
        last_run_at: now.toISOString(),
        updated_at: now.toISOString(),
      })
      .eq("id", s.id)
      .eq("next_run_at", s.next_run_at)
      .select("id")
      .maybeSingle();
    if (!claimed) continue;

    // Never stack drills. A schedule tighter than a run takes would otherwise
    // queue runs faster than they complete, and concurrent faults make an
    // observation window uninterpretable — you cannot attribute a latency
    // spike to one of two simultaneous injections. Skip and say why.
    const { data: inFlight } = await supabase
      .from("audit_runs")
      .select("id")
      .eq("org_id", s.org_id)
      .in("status", LIVE_RUN_STATUSES)
      .limit(1);
    if (inFlight?.length) {
      const reason = `skipped at ${now.toISOString()} — a drill was still running`;
      console.warn(`scheduler: "${s.name}" ${reason}`);
      await supabase
        .from("schedules")
        .update({ last_skip_reason: reason })
        .eq("id", s.id);
      continue;
    }

    // Validate before launching rather than trusting stored jsonb: the column
    // is schemaless, and a playbook that fails validation inside the
    // orchestrator would fail the RUN instead of the schedule that caused it.
    const parsed = Playbook.safeParse(s.playbook);
    if (!parsed.success) {
      const reason = `disabled — stored playbook is invalid: ${parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")}`;
      console.error(`scheduler: "${s.name}" ${reason}`);
      await supabase
        .from("schedules")
        .update({ enabled: false, last_skip_reason: reason })
        .eq("id", s.id);
      continue;
    }

    const { error: insErr } = await supabase.from("audit_runs").insert({
      org_id: s.org_id,
      status: "requested",
      playbook: parsed.data,
    });
    if (insErr) {
      console.error(`scheduler: "${s.name}" could not launch: ${insErr.message}`);
      continue;
    }

    await supabase
      .from("schedules")
      .update({ last_skip_reason: null })
      .eq("id", s.id);
    console.log(`scheduler: launched "${s.name}" (next at ${advanced.toISOString()})`);
    fired += 1;
  }

  return fired;
}
