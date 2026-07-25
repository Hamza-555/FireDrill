import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { Card, Chip, Kpi, Note, ScoreBar } from "@/ui/primitives";

interface ServiceRow {
  id: string;
  name: string;
  signoz_service_name: string;
  resilience_score: number | null;
  observability_score: number | null;
}

interface EdgeRow {
  from_service: string;
  to_service: string;
}

function useServices(orgId: string | undefined) {
  return useQuery({
    queryKey: ["services", orgId],
    enabled: !!orgId,
    queryFn: async () => {
      // RLS scopes both tables to the caller's org; the explicit eq keeps the
      // query intent obvious and lets us key the cache on orgId.
      const [services, edges] = await Promise.all([
        supabase
          .from("services")
          .select(
            "id, name, signoz_service_name, resilience_score, observability_score",
          )
          .eq("org_id", orgId!)
          .order("name"),
        supabase
          .from("topology_edges")
          .select("from_service, to_service")
          .eq("org_id", orgId!),
      ]);
      if (services.error) throw services.error;
      if (edges.error) throw edges.error;
      return {
        services: (services.data ?? []) as ServiceRow[],
        edges: (edges.data ?? []) as EdgeRow[],
      };
    },
  });
}

// A service nothing calls is an entry point — the outermost surface an attack
// (or a real user) hits first.
function isEntryPoint(name: string, edges: EdgeRow[]): boolean {
  return !edges.some((e) => e.to_service === name);
}

function dependencies(name: string, edges: EdgeRow[]): string[] {
  return edges.filter((e) => e.from_service === name).map((e) => e.to_service);
}

export function ServicesPage() {
  const { currentOrg } = useOrg();
  const orgId = currentOrg?.id;
  const qc = useQueryClient();
  const { data, isLoading, error } = useServices(orgId);

  // Scores are written by the agent at the end of a run, long after this page
  // was rendered, and nothing here was listening — so a drill would finish,
  // the report would show new numbers, and the catalog would keep showing the
  // old ones until a manual reload. Recon rewrites the topology on the same
  // schedule, so watch inserts too.
  useEffect(() => {
    if (!orgId) return;
    const invalidate = () => qc.invalidateQueries({ queryKey: ["services", orgId] });
    const channel = supabase
      .channel(`services:${orgId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "services",
          filter: `org_id=eq.${orgId}`,
        },
        invalidate,
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [orgId, qc]);

  const services = data?.services ?? [];
  const edges = data?.edges ?? [];
  const tested = services.filter((s) => s.observability_score !== null);

  // Untested services sink to the bottom: a score you have is more interesting
  // than a dash, and it puts the weakest scores at the top of the list.
  const sorted = [...services].sort((a, b) => {
    const at = a.observability_score === null ? 1 : 0;
    const bt = b.observability_score === null ? 1 : 0;
    if (at !== bt) return at - bt;
    if (at === 1) return a.name.localeCompare(b.name);
    return (a.observability_score ?? 0) - (b.observability_score ?? 0);
  });

  return (
    <Page
      title="Services"
      subtitle="Topology discovered from live traces. Scores appear once experiments have actually run against a service — an untested service is unknown, not healthy."
    >
      {isLoading && <Note>Loading services…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}
      {!isLoading && !error && services.length === 0 && (
        <Note icon="⬡">
          No services discovered yet. Run recon (the agent's 01-recon stage) to
          populate the catalog from live traces.
        </Note>
      )}

      {services.length > 0 && (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Kpi label="Services" value={services.length} />
            <Kpi label="Dependencies" value={edges.length} />
            <Kpi
              label="Scored"
              value={`${tested.length}/${services.length}`}
              tone={tested.length ? "accent" : "default"}
              sub="have been attacked at least once"
            />
          </div>

          <Card padded={false} className="divide-y divide-border">
            <div className="grid grid-cols-[1.4fr_1.6fr_auto_auto] items-center gap-4 px-4 py-2.5 text-[0.7rem] font-medium uppercase tracking-[0.08em] text-faint">
              <span>Service</span>
              <span>Depends on</span>
              <span className="w-36 text-right">Resilience</span>
              <span className="w-36 text-right">Observability</span>
            </div>

            {sorted.map((s) => {
              const deps = dependencies(s.signoz_service_name, edges);
              return (
                <div
                  key={s.id}
                  className="grid grid-cols-[1.4fr_1.6fr_auto_auto] items-center gap-4 px-4 py-3 transition hover:bg-elevated/50"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate font-medium">{s.name}</span>
                    {isEntryPoint(s.signoz_service_name, edges) && (
                      <Chip className="border-accent/30 text-accent-hi">
                        entry point
                      </Chip>
                    )}
                  </div>
                  <div className="truncate text-sm text-faint">
                    {deps.length ? deps.join(", ") : "—"}
                  </div>
                  <div className="w-36 text-right">
                    <ScoreBar value={s.resilience_score} />
                  </div>
                  <div className="w-36 text-right">
                    <ScoreBar value={s.observability_score} />
                  </div>
                </div>
              );
            })}
          </Card>
        </>
      )}
    </Page>
  );
}
