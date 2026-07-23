import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { StatusBadge } from "@/features/experiments/timeline";
import { RunAuditButton } from "@/features/audit/RunAuditButton";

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
        recent: exps.slice(0, 6).map((e: any) => ({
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
      subtitle={
        loading
          ? "Loading…"
          : currentOrg
            ? `${currentOrg.name} — resilience at a glance`
            : "No organization selected"
      }
    >
      {(isLoading || loading) && <Note>Loading…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}

      {data && (
        <div className="space-y-6">
          <p className="text-sm text-[--color-fg]">
            FireDrill has attacked this system{" "}
            <strong>{data.experiments}</strong> time
            {data.experiments === 1 ? "" : "s"}, found{" "}
            <strong>{data.blindSpots}</strong> observability blind spot
            {data.blindSpots === 1 ? "" : "s"}, and applied{" "}
            <strong>{data.fixesApplied}</strong> fix
            {data.fixesApplied === 1 ? "" : "es"} in SigNoz.
          </p>

          <RunAuditButton />

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat to="/services" label="Services" value={data.services} />
            <Stat to="/experiments" label="Experiments" value={data.experiments} />
            <Stat to="/findings" label="Blind spots" value={data.blindSpots} accent={data.blindSpots > 0} />
            <Stat to="/findings" label="Resilience gaps" value={data.resilienceGaps} />
            <Stat to="/experiments" label="Fixes applied" value={data.fixesApplied} />
            <Stat to="/reports" label="Reports" value={data.reports} />
          </div>

          <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
            <section className="space-y-3">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[--color-muted]">
                Recent experiments
              </h2>
              {data.recent.length === 0 ? (
                <Note>No experiments yet.</Note>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-[--color-border]">
                  <table className="w-full text-sm">
                    <tbody>
                      {data.recent.map((e) => (
                        <tr
                          key={e.id}
                          className="border-b border-[--color-border] last:border-0 hover:bg-[--color-surface]"
                        >
                          <td className="px-4 py-2.5">
                            <Link
                              to="/experiments/$experimentId"
                              params={{ experimentId: e.id }}
                              className="font-medium text-[--color-accent] hover:underline"
                            >
                              {e.service_name}
                            </Link>
                          </td>
                          <td className="px-4 py-2.5">
                            <code className="text-xs">{e.action_type}</code>
                          </td>
                          <td className="px-4 py-2.5">
                            <StatusBadge status={e.status} />
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right text-[--color-muted]">
                            {new Date(e.created_at).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="space-y-3">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[--color-muted]">
                Agent cost
              </h2>
              <div className="rounded-lg border border-[--color-border] p-4">
                <div className="text-xs text-[--color-muted]">Total AI spend</div>
                <div className="mt-1 text-3xl font-semibold tabular-nums text-[--color-accent]">
                  ${data.totalCost.toFixed(4)}
                </div>
                <Link
                  to="/ai-spend"
                  className="mt-3 inline-block text-xs text-[--color-accent] hover:underline"
                >
                  Break down by stage →
                </Link>
              </div>
            </section>
          </div>
        </div>
      )}
    </Page>
  );
}

function Stat({
  label,
  value,
  to,
  accent,
}: {
  label: string;
  value: number;
  to: string;
  accent?: boolean;
}) {
  return (
    <Link
      to={to}
      className="rounded-lg border border-[--color-border] p-4 transition-colors hover:bg-[--color-surface]"
    >
      <div className="text-xs text-[--color-muted]">{label}</div>
      <div
        className={`mt-1 text-2xl font-semibold tabular-nums ${
          accent ? "text-[--color-accent]" : ""
        }`}
      >
        {value}
      </div>
    </Link>
  );
}

function Note({ children, tone }: { children: React.ReactNode; tone?: "error" }) {
  const cls =
    tone === "error"
      ? "border-red-500/40 bg-red-500/5 text-red-500"
      : "border-dashed border-[--color-border] text-[--color-muted]";
  return <div className={`rounded-lg border p-8 text-sm ${cls}`}>{children}</div>;
}
