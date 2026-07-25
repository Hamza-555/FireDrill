import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { RunAuditButton } from "@/features/audit/RunAuditButton";
import { AgentRoster } from "@/features/agents/AgentRoster";
import { Card, Kpi, Mono, Note, SectionHeading } from "@/ui/primitives";
import { StatusPill } from "@/ui/status";

interface RecentExperiment {
  id: string;
  action_type: string;
  status: string;
  created_at: string;
  service_name: string;
}
interface Overview {
  services: number;
  experiments: number;
  blindSpots: number;
  resilienceGaps: number;
  fixesApplied: number;
  reports: number;
  totalCost: number;
  recent: RecentExperiment[];
}

function useOverview(orgId: string | undefined) {
  return useQuery({
    queryKey: ["overview", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<Overview> => {
      const [servicesRes, expsRes, reportsRes, spendRes] = await Promise.all([
        supabase.from("services").select("id", { count: "exact", head: true }).eq("org_id", orgId!),
        supabase
          .from("experiments")
          .select("id, action_type, status, created_at, service:services(name)")
          .eq("org_id", orgId!)
          .order("created_at", { ascending: false }),
        supabase.from("reports").select("id", { count: "exact", head: true }).eq("org_id", orgId!),
        supabase.from("ai_spend").select("cost_usd").eq("org_id", orgId!),
      ]);

      const exps = expsRes.data ?? [];
      const expIds = exps.map((e: any) => e.id);

      const findings = expIds.length
        ? (await supabase.from("findings").select("id, kind").in("experiment_id", expIds)).data ?? []
        : [];
      const findingIds = findings.map((f: any) => f.id);
      const rems = findingIds.length
        ? (await supabase.from("remediations").select("approval_state").in("finding_id", findingIds)).data ?? []
        : [];

      const totalCost = (spendRes.data ?? []).reduce(
        (n: number, r: any) => n + Number(r.cost_usd ?? 0),
        0,
      );

      return {
        services: servicesRes.count ?? 0,
        experiments: exps.length,
        blindSpots: findings.filter((f: any) => f.kind === "observability_gap").length,
        resilienceGaps: findings.filter((f: any) => f.kind === "resilience_gap").length,
        fixesApplied: rems.filter((r: any) => r.approval_state === "applied").length,
        reports: reportsRes.count ?? 0,
        totalCost,
        recent: exps.slice(0, 7).map((e: any) => ({
          id: e.id,
          action_type: e.action_type,
          status: e.status,
          created_at: e.created_at,
          service_name: e.service?.name ?? "—",
        })),
      };
    },
  });
}

export function OverviewPage() {
  const { currentOrg, loading } = useOrg();
  const { data, isLoading, error } = useOverview(currentOrg?.id);

  return (
    <Page
      title="Overview"
      subtitle="FireDrill continuously attacks your infrastructure to verify your observability before production does."
    >
      {(isLoading || loading) && <Note>Loading…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}

      {data && (
        <div className="space-y-8">
          <RunAuditButton />

          {/* The demo line, as the product's own claim about itself. */}
          <p className="text-lg leading-relaxed tracking-[-0.01em] text-muted">
            FireDrill has attacked this system{" "}
            <Figure value={data.experiments} /> time
            {data.experiments === 1 ? "" : "s"}, found{" "}
            <Figure value={data.blindSpots} tone="danger" /> observability blind
            spot{data.blindSpots === 1 ? "" : "s"}, and applied{" "}
            <Figure value={data.fixesApplied} tone="ok" /> fix
            {data.fixesApplied === 1 ? "" : "es"} in SigNoz.
          </p>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Kpi to="/services" label="Services" value={data.services} />
            <Kpi to="/experiments" label="Experiments" value={data.experiments} />
            <Kpi
              to="/findings"
              label="Blind spots"
              value={data.blindSpots}
              tone={data.blindSpots > 0 ? "danger" : "ok"}
            />
            <Kpi to="/findings" label="Resilience gaps" value={data.resilienceGaps} />
            <Kpi
              to="/experiments"
              label="Fixes applied"
              value={data.fixesApplied}
              tone={data.fixesApplied > 0 ? "ok" : "default"}
            />
            <Kpi to="/reports" label="Reports" value={data.reports} />
          </div>

          <AgentRoster />

          <div className="grid gap-6 lg:grid-cols-[1.9fr_1fr]">
            <section className="space-y-3">
              <SectionHeading
                title="Recent activity"
                action={
                  <Link
                    to="/experiments"
                    className="text-xs text-accent-hi transition hover:underline"
                  >
                    View all →
                  </Link>
                }
              />
              {data.recent.length === 0 ? (
                <Note icon="◉">
                  No experiments yet — run an audit above and the agent will
                  design its first one from your topology.
                </Note>
              ) : (
                <Card padded={false} className="divide-y divide-border">
                  {data.recent.map((e) => (
                    <Link
                      key={e.id}
                      to="/experiments/$experimentId"
                      params={{ experimentId: e.id }}
                      className="flex items-center gap-4 px-4 py-3 transition hover:bg-elevated/60"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{e.service_name}</div>
                        <div className="mt-1 flex items-center gap-2">
                          <Mono>{e.action_type}</Mono>
                        </div>
                      </div>
                      <StatusPill status={e.status} size="sm" />
                      <div className="w-28 shrink-0 text-right text-xs tabular-nums text-faint">
                        {relativeTime(e.created_at)}
                      </div>
                    </Link>
                  ))}
                </Card>
              )}
            </section>

            <section className="space-y-3">
              <SectionHeading title="Agent cost" />
              <Card>
                <div className="text-xs text-muted">Total AI spend</div>
                <div className="mt-1.5 bg-gradient-to-r from-accent-hi to-accent-2 bg-clip-text text-4xl font-semibold tracking-tight tabular-nums text-transparent">
                  ${data.totalCost.toFixed(4)}
                </div>
                <p className="mt-3 text-xs leading-relaxed text-faint">
                  Rolled up from the agent's own{" "}
                  <span className="font-mono">gen_ai.*</span> spans, so it agrees
                  with SigNoz by construction.
                </p>
                <Link
                  to="/ai-spend"
                  className="mt-3 inline-block text-xs text-accent-hi transition hover:underline"
                >
                  Break down by agent →
                </Link>
              </Card>
            </section>
          </div>
        </div>
      )}
    </Page>
  );
}

/** A number that reads as a number inside a sentence. */
function Figure({
  value,
  tone = "default",
}: {
  value: number;
  tone?: "default" | "danger" | "ok";
}) {
  const cls = {
    default: "text-fg",
    danger: value > 0 ? "text-danger" : "text-fg",
    ok: value > 0 ? "text-ok" : "text-fg",
  }[tone];
  return (
    <strong className={`font-semibold tabular-nums ${cls}`}>{value}</strong>
  );
}

/** Short relative time — "3m ago" scans faster than a full locale timestamp. */
function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}
