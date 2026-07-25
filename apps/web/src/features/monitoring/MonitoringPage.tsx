// The two systems FireDrill writes into, side by side.
//
// SigNoz holds the alert rules. n8n holds the watchdogs — the detectors that
// exist precisely because SigNoz cannot host them: when ingestion stops, a
// SigNoz threshold rule has no series to compare and never fires, so the only
// thing that can notice runs outside the telemetry pipeline.
//
// Nothing here talks to either system. The browser holds no SigNoz key and no
// n8n key, and it is not going to start: the agent mirrors both into
// monitoring_state and this reads that. Which means the page can be stale, so
// it says how stale rather than pretending to be live.
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EMPTY_MONITORING, type MonitoringState } from "@firedrill/shared";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { Card, Chip, Kpi, Note, SectionHeading } from "@/ui/primitives";

function useMonitoring(orgId: string | undefined) {
  return useQuery({
    queryKey: ["monitoring", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<MonitoringState | null> => {
      const { data, error } = await supabase
        .from("monitoring_state")
        .select("payload, updated_at")
        .eq("org_id", orgId!)
        .maybeSingle();
      if (error) throw error;
      return (data?.payload as MonitoringState) ?? null;
    },
  });
}

/** Minutes since a timestamp, or null if it isn't parseable. */
function ageMinutes(iso: string | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.floor((Date.now() - t) / 60_000) : null;
}

export function MonitoringPage() {
  const { currentOrg } = useOrg();
  const orgId = currentOrg?.id;
  const qc = useQueryClient();
  const { data, isLoading, error } = useMonitoring(orgId);

  // The agent refreshes the row about once a minute; reflect that without a
  // reload so the page tracks reality on its own.
  useEffect(() => {
    if (!orgId) return;
    const channel = supabase
      .channel(`monitoring:${orgId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "monitoring_state",
          filter: `org_id=eq.${orgId}`,
        },
        () => qc.invalidateQueries({ queryKey: ["monitoring", orgId] }),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [orgId, qc]);

  const state = data ?? EMPTY_MONITORING;
  const age = ageMinutes(state.updated_at);
  // The agent writes this every 60s while it runs, so a few minutes of silence
  // means the agent is down — worth saying, since everything below is then a
  // photograph rather than a view.
  const stale = age === null || age > 3;

  const firingCount = state.signoz.firing.length;
  const watchdogs = state.n8n.workflows;
  const activeWatchdogs = watchdogs.filter((w) => w.active).length;
  const watchdogFirings = watchdogs.reduce((n, w) => n + w.failures_24h, 0);

  return (
    <Page
      title="Monitoring"
      subtitle="Where FireDrill writes its fixes: alert rules into SigNoz, and watchdogs into n8n for the one failure SigNoz structurally cannot catch."
    >
      {isLoading && <Note>Loading…</Note>}
      {error && (
        <Note tone="error">Failed to load: {(error as Error).message}</Note>
      )}

      {!isLoading && !data && (
        <Note icon="◐">
          Nothing mirrored yet. The agent snapshots SigNoz and n8n about once a
          minute while it's running — start it and this fills in.
        </Note>
      )}

      {data && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Kpi label="Alert rules" value={state.signoz.rules.length} />
            <Kpi
              label="Firing now"
              value={firingCount}
              tone={firingCount > 0 ? "danger" : "default"}
            />
            <Kpi
              label="Watchdogs"
              value={`${activeWatchdogs}/${watchdogs.length}`}
              sub="active"
              tone={activeWatchdogs ? "accent" : "default"}
            />
            <Kpi
              label="Watchdog alerts"
              value={watchdogFirings}
              sub="last 24h"
              tone={watchdogFirings > 0 ? "danger" : "default"}
            />
          </div>

          {stale && (
            <Note tone="warn" icon="◷">
              Last refreshed{" "}
              {age === null ? "never" : `${age} minute${age === 1 ? "" : "s"} ago`}.
              The agent updates this every minute while it's running, so this is
              a snapshot rather than a live view.
            </Note>
          )}

          <SigNozSection signoz={state.signoz} />
          <N8nSection n8n={state.n8n} />
        </div>
      )}
    </Page>
  );
}

function SigNozSection({ signoz }: { signoz: MonitoringState["signoz"] }) {
  const rules = [...signoz.rules].sort((a, b) => {
    // Firing first — it is the only row anyone is looking for.
    const af = a.state === "firing" ? 0 : 1;
    const bf = b.state === "firing" ? 0 : 1;
    return af - bf || a.name.localeCompare(b.name);
  });

  return (
    <section className="space-y-3">
      <SectionHeading
        title="SigNoz alert rules"
        count={rules.length}
        hint="Every rule in the account, not just the ones FireDrill created — a drill is only honest if it counts what was already there."
        action={
          signoz.url ? (
            <a
              href={`${signoz.url}/alerts`}
              target="_blank"
              rel="noreferrer noopener"
              className="text-xs text-accent-hi transition hover:underline"
            >
              Open SigNoz ↗
            </a>
          ) : undefined
        }
      />

      {!signoz.reachable && (
        <Note tone="error">
          SigNoz was unreachable at the last refresh
          {signoz.url ? ` (${signoz.url})` : ""}.
        </Note>
      )}

      {signoz.reachable && rules.length === 0 && (
        <Note icon="○">
          No alert rules exist. Every fault FireDrill injects will read as a
          blind spot — which is accurate, and the point.
        </Note>
      )}

      {rules.length > 0 && (
        <Card padded={false} className="divide-y divide-border">
          {rules.map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-center gap-3 px-4 py-3"
            >
              <span className="min-w-0 flex-1 truncate font-medium">
                {r.name}
              </span>
              {r.disabled && <Chip>disabled</Chip>}
              {r.state === "firing" ? (
                <Chip className="border-danger/40 text-danger">firing</Chip>
              ) : (
                <span className="text-xs text-faint">{r.state ?? "inactive"}</span>
              )}
              {signoz.url && (
                <a
                  href={`${signoz.url}/alerts/overview?ruleId=${encodeURIComponent(r.id)}`}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="shrink-0 text-xs text-accent-hi transition hover:underline"
                >
                  open ↗
                </a>
              )}
            </div>
          ))}
        </Card>
      )}
    </section>
  );
}

function N8nSection({ n8n }: { n8n: MonitoringState["n8n"] }) {
  return (
    <section className="space-y-3">
      <SectionHeading
        title="n8n watchdogs"
        count={n8n.workflows.length}
        hint="Out-of-band detectors. A failed run here is not a bug — it is the watchdog firing."
        action={
          n8n.url && n8n.configured ? (
            <a
              href={n8n.url}
              target="_blank"
              rel="noreferrer noopener"
              className="text-xs text-accent-hi transition hover:underline"
            >
              Open n8n ↗
            </a>
          ) : undefined
        }
      />

      {!n8n.configured && (
        <Note icon="○">
          n8n isn't configured, so the watchdog remediation isn't offered. Set{" "}
          <code className="font-mono">N8N_API_KEY</code> to enable it. Everything
          else works without it — you just can't close a telemetry blackout,
          because no SigNoz rule can.
        </Note>
      )}

      {n8n.configured && !n8n.reachable && (
        <Note tone="error">
          n8n was unreachable at the last refresh ({n8n.url}).
        </Note>
      )}

      {n8n.reachable && n8n.workflows.length === 0 && (
        <Note icon="○">
          No workflows yet. Run the telemetry-blackout drill and approve the fix
          it proposes — FireDrill writes the watchdog itself.
        </Note>
      )}

      {n8n.workflows.length > 0 && (
        <Card padded={false} className="divide-y divide-border">
          {n8n.workflows.map((w) => (
            <div key={w.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{w.name}</div>
                <div className="mt-1 text-xs text-faint">
                  {w.runs_24h} run{w.runs_24h === 1 ? "" : "s"} in 24h
                  {w.last_run_at
                    ? ` · last ${new Date(w.last_run_at).toLocaleTimeString()}`
                    : ""}
                </div>
              </div>
              {w.failures_24h > 0 && (
                <Chip className="border-danger/40 text-danger">
                  {w.failures_24h} alert{w.failures_24h === 1 ? "" : "s"} / 24h
                </Chip>
              )}
              {w.active ? (
                <Chip className="border-ok/40 text-ok">active</Chip>
              ) : (
                <Chip className="border-warn/40 text-warn">paused</Chip>
              )}
              {n8n.url && (
                <a
                  href={`${n8n.url}/workflow/${encodeURIComponent(w.id)}`}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="shrink-0 text-xs text-accent-hi transition hover:underline"
                >
                  open ↗
                </a>
              )}
            </div>
          ))}
        </Card>
      )}
    </section>
  );
}
