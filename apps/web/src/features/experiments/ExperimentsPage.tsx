import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { Card, Mono, Note } from "@/ui/primitives";
import { StatusPill } from "@/ui/status";
import { RunAuditButton } from "@/features/audit/RunAuditButton";

interface ExperimentRow {
  id: string;
  hypothesis: string;
  action_type: string;
  status: string;
  created_at: string;
  service: { name: string } | null;
}

function useExperiments(orgId: string | undefined) {
  return useQuery({
    queryKey: ["experiments", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<ExperimentRow[]> => {
      const { data, error } = await supabase
        .from("experiments")
        .select("id, hypothesis, action_type, status, created_at, service:services(name)")
        .eq("org_id", orgId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as unknown as ExperimentRow[];
    },
  });
}

export function ExperimentsPage() {
  const { currentOrg } = useOrg();
  const { data: experiments = [], isLoading, error } = useExperiments(currentOrg?.id);

  // Grouping by day turns a flat log into a history you can talk through —
  // "last night it ran fourteen times" is the demo line, and this is where you
  // see it.
  const groups = groupByDay(experiments);

  return (
    <Page
      title="Experiments"
      subtitle="Every chaos experiment the agent designed, injected, and audited — newest first."
    >
      <RunAuditButton />

      {isLoading && <Note>Loading experiments…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}
      {!isLoading && !error && experiments.length === 0 && (
        <Note icon="◉">
          No experiments yet. Run an audit above — the agent designs them from
          your live topology.
        </Note>
      )}

      {groups.map(([day, rows]) => (
        <section key={day} className="space-y-3">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[0.8rem] font-semibold uppercase tracking-[0.08em] text-muted">
              {day}
            </h2>
            <span className="text-xs tabular-nums text-faint">
              {rows.length} experiment{rows.length === 1 ? "" : "s"}
            </span>
          </div>

          <div className="space-y-2">
            {rows.map((e) => (
              <Link
                key={e.id}
                to="/experiments/$experimentId"
                params={{ experimentId: e.id }}
                className="block"
              >
                <Card interactive className="px-4 py-3.5">
                  <div className="flex items-start gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">
                          {e.service?.name ?? "—"}
                        </span>
                        <Mono>{e.action_type}</Mono>
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-muted">
                        {e.hypothesis}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <StatusPill status={e.status} size="sm" />
                      <span className="text-xs tabular-nums text-faint">
                        {new Date(e.created_at).toLocaleTimeString([], {
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                  </div>
                </Card>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </Page>
  );
}

/** Newest day first, preserving the newest-first order inside each day. */
function groupByDay(rows: ExperimentRow[]): [string, ExperimentRow[]][] {
  const today = new Date().toDateString();
  const yesterday = new Date(Date.now() - 86400000).toDateString();

  const map = new Map<string, ExperimentRow[]>();
  for (const r of rows) {
    const d = new Date(r.created_at).toDateString();
    const label =
      d === today
        ? "Today"
        : d === yesterday
          ? "Yesterday"
          : new Date(r.created_at).toLocaleDateString(undefined, {
              weekday: "long",
              month: "short",
              day: "numeric",
            });
    (map.get(label) ?? map.set(label, []).get(label)!).push(r);
  }
  return [...map.entries()];
}
