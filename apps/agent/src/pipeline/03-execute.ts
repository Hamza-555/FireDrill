// Stage 03 — EXECUTE: dispatch one planned experiment to the chaos runner.
//
// The agent never touches Docker itself; it asks the runner (authed by shared
// secret) to inject the fault, then records the injection on the timeline. The
// runner time-boxes and auto-reverts the fault, so 03-execute is fire-and-log:
// it flips the experiment to `running`, stamps started_at, and emits an
// `injected` event. 04-observe takes over from there.
import { RunnerResponse, type RunnerResponse as RunnerResponseT } from "@firedrill/shared";
import { db, logEvent } from "../lib/db";

interface ExperimentRow {
  id: string;
  action_type: string;
  params: Record<string, unknown>;
  status: string;
}

export async function runExecute(
  experimentId: string,
): Promise<RunnerResponseT> {
  const supabase = db();

  const { data: exp, error } = await supabase
    .from("experiments")
    .select("id, action_type, params, status")
    .eq("id", experimentId)
    .single<ExperimentRow>();
  if (error) throw new Error(`execute: load experiment failed: ${error.message}`);
  if (exp.status !== "planned") {
    throw new Error(
      `execute: experiment ${experimentId} is "${exp.status}", expected "planned"`,
    );
  }

  // 127.0.0.1, not localhost — on Windows the latter resolves to IPv6 ::1 first
  // and can miss an IPv4-bound runner.
  const runnerUrl = process.env.RUNNER_URL ?? "http://127.0.0.1:4100";
  const secret = process.env.RUNNER_SHARED_SECRET;
  if (!secret) throw new Error("execute: RUNNER_SHARED_SECRET is not set");

  // Mark running BEFORE dispatch so a crash mid-injection is visible as a stuck
  // `running` row rather than silently staying `planned`.
  const startedAt = new Date().toISOString();
  await supabase
    .from("experiments")
    .update({ status: "running", started_at: startedAt })
    .eq("id", experimentId);

  let body: unknown;
  const dispatch = () =>
    fetch(`${runnerUrl}/inject`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-firedrill-secret": secret,
      },
      body: JSON.stringify({
        experiment_id: experimentId,
        action_type: exp.action_type,
        params: exp.params,
      }),
    });

  // A connection-level failure ("fetch failed") usually means the runner isn't
  // up, but can also be a transient blip under load — retry the CONNECTION a few
  // times with backoff. An HTTP error response is a real rejection: don't retry.
  let res: Response | undefined;
  let connectErr = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      res = await dispatch();
      break;
    } catch (err) {
      connectErr = err instanceof Error ? err.message : String(err);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }

  try {
    if (!res) {
      throw new Error(
        `runner unreachable at ${runnerUrl} (${connectErr}) — is it running? ` +
          `Start it: pnpm --filter @firedrill/runner start`,
      );
    }
    body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = (body as { error?: string }).error ?? `HTTP ${res.status}`;
      throw new Error(`runner rejected injection: ${err}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await supabase
      .from("experiments")
      .update({ status: "failed", ended_at: new Date().toISOString() })
      .eq("id", experimentId);
    await logEvent(
      experimentId,
      "injected",
      { ok: false, error: message },
      "chaos",
    );
    throw new Error(`execute: ${message}`);
  }

  const response = RunnerResponse.parse(body);
  await logEvent(
    experimentId,
    "injected",
    {
      action_type: response.action_type,
      target_container: response.target_container,
      started_at: response.started_at,
      detail: response.detail,
    },
    "chaos",
  );

  return response;
}
