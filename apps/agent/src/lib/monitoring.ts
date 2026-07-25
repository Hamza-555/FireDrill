// Mirror SigNoz + n8n into `monitoring_state` so the web can render them.
//
// Neither system is reachable from the browser, both need privileged keys
// so the agent is the only component that can answer "what alert rules exist"
// and "what watchdogs are running". It polls on a timer and writes a snapshot;
// the web subscribes to the row over Realtime.
//
// Every failure here is non-fatal by design. This is a display cache: if
// SigNoz is unreachable the page should say so, not break, and an audit run
// must never fail because a cosmetic refresh did.
import {
  MonitoringState,
  type MonitoringState as MonitoringStateT,
  type N8nWorkflowView,
  type SigNozRuleView,
} from "@firedrill/shared";
import { listAlertRules, listActiveAlerts, signozBaseUrl } from "@firedrill/signoz";
import { n8nBaseUrl, n8nConfigured, n8nFetch } from "@firedrill/n8n";
import { db } from "./db";
import { refreshCapabilities } from "./capabilities";

const DAY_MS = 24 * 60 * 60 * 1000;

interface RawExecution {
  id?: string | number;
  workflowId?: string | number;
  status?: string;
  startedAt?: string;
}

interface RawWorkflow {
  id?: string | number;
  name?: string;
  active?: boolean;
}

async function readSigNoz(): Promise<MonitoringStateT["signoz"]> {
  const url = (() => {
    try {
      return signozBaseUrl();
    } catch {
      return "";
    }
  })();

  try {
    const [rules, active] = await Promise.all([
      listAlertRules(),
      listActiveAlerts().catch(() => []),
    ]);
    const firing = new Set(active.map((a) => a.name));
    return {
      url,
      reachable: true,
      rules: rules.map(
        (r): SigNozRuleView => ({
          id: r.id,
          name: r.name,
          // Prefer the live firing list over the rule's stored state: the rule
          // row lags, and "is it firing right now" is the thing being asked.
          state: firing.has(r.name) ? "firing" : (r.state ?? null),
          disabled: r.disabled,
          ours: false,
        }),
      ),
      firing: [...firing],
    };
  } catch (err) {
    console.warn(
      `monitoring: SigNoz unreachable (${err instanceof Error ? err.message : err})`,
    );
    return { url, reachable: false, rules: [], firing: [] };
  }
}

async function readN8n(): Promise<MonitoringStateT["n8n"]> {
  const url = n8nBaseUrl();
  if (!n8nConfigured()) {
    return { url, configured: false, reachable: false, workflows: [] };
  }

  try {
    const [wfRes, exRes] = await Promise.all([
      n8nFetch<{ data?: RawWorkflow[] }>("/api/v1/workflows?limit=250"),
      // One call for all recent executions, then grouped, rather than one
      // call per workflow, which grows with the number of watchdogs.
      n8nFetch<{ data?: RawExecution[] }>("/api/v1/executions?limit=250").catch(
        () => ({ data: [] as RawExecution[] }),
      ),
    ]);

    const since = Date.now() - DAY_MS;
    const byWorkflow = new Map<string, RawExecution[]>();
    for (const e of exRes.data ?? []) {
      const key = String(e.workflowId ?? "");
      if (!key) continue;
      const bucket = byWorkflow.get(key);
      if (bucket) bucket.push(e);
      else byWorkflow.set(key, [e]);
    }

    return {
      url,
      configured: true,
      reachable: true,
      workflows: (wfRes.data ?? []).map((w): N8nWorkflowView => {
        const id = String(w.id ?? "");
        const runs = (byWorkflow.get(id) ?? []).sort(
          (a, b) => Date.parse(b.startedAt ?? "") - Date.parse(a.startedAt ?? ""),
        );
        const recent = runs.filter((r) => Date.parse(r.startedAt ?? "") >= since);
        return {
          id,
          name: w.name ?? "(unnamed)",
          active: Boolean(w.active),
          last_status: runs[0]?.status ?? null,
          last_run_at: runs[0]?.startedAt ?? null,
          // For a watchdog a failed run is not a bug, it is the alert firing.
          failures_24h: recent.filter((r) => r.status === "error").length,
          runs_24h: recent.length,
        };
      }),
    };
  } catch (err) {
    console.warn(
      `monitoring: n8n unreachable (${err instanceof Error ? err.message : err})`,
    );
    return { url, configured: true, reachable: false, workflows: [] };
  }
}

async function readRunner(): Promise<MonitoringStateT["runner"]> {
  const url = process.env.RUNNER_URL ?? "http://127.0.0.1:4100";
  try {
    // Unauthenticated by design, /capabilities reveals what is breakable, not
    // how to break it, and the web needs it to render honest choices.
    const res = await fetch(`${url}/capabilities`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const caps = (await res.json()) as {
      containers?: string[];
      denied?: string[];
      project?: string;
    };
    return {
      url,
      reachable: true,
      project: caps.project ?? null,
      attackable: caps.containers?.length ?? 0,
      denied: caps.denied ?? [],
    };
  } catch (err) {
    console.warn(
      `monitoring: runner unreachable (${err instanceof Error ? err.message : err})`,
    );
    return { url, reachable: false, project: null, attackable: 0, denied: [] };
  }
}

/** Poll all three systems and snapshot the result for one org. */
export async function refreshMonitoringState(
  orgId: string,
): Promise<MonitoringStateT> {
  const [signoz, n8n, runner] = await Promise.all([
    readSigNoz(),
    readN8n(),
    readRunner(),
  ]);
  const state = MonitoringState.parse({
    signoz,
    n8n,
    runner,
    updated_at: new Date().toISOString(),
  });

  const { error } = await db()
    .from("monitoring_state")
    .upsert(
      { org_id: orgId, payload: state, updated_at: state.updated_at },
      { onConflict: "org_id" },
    );
  if (error) {
    console.error(`monitoring: cache write failed: ${error.message}`);
  }
  return state;
}

/** Refresh every org. Cheap: two HTTP calls, shared across all orgs. */
export async function refreshAllOrgs(): Promise<void> {
  const { data, error } = await db().from("orgs").select("id");
  if (error) {
    console.error(`monitoring: org list failed: ${error.message}`);
    return;
  }
  for (const org of data ?? []) {
    const orgId = org.id as string;
    await refreshMonitoringState(orgId).catch((err) =>
      console.error(`monitoring: refresh failed for ${orgId}:`, err),
    );
    // The capability snapshot rides the same tick.
    //
    // It used to be written only by the plan stage, so between drills it was
    // frozen at whatever the runner reported during the last one. Crash a
    // machine mid-experiment and the snapshot keeps a container that is now
    // stopped, or loses one that has since come back, and the service picker
    // quietly disagrees with reality until someone runs another drill.
    //
    // Seen exactly that: a power cut during a collector outage left the
    // snapshot holding 16 containers with no otel-collector, while the runner
    // was reporting 17. The Monitoring page was right and the picker was wrong,
    // because only one of the two was on a timer.
    await refreshCapabilities(orgId).catch((err) =>
      console.error(`monitoring: capability refresh failed for ${orgId}:`, err),
    );
  }
}
