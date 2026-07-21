import { useQuery } from "@tanstack/react-query";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";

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

function Score({ value }: { value: number | null }) {
  if (value === null) {
    return <span className="text-[--color-muted]">—</span>;
  }
  const tone =
    value >= 80 ? "text-green-500" : value >= 50 ? "text-amber-500" : "text-red-500";
  return <span className={tone}>{value.toFixed(0)}</span>;
}

export function ServicesPage() {
  const { currentOrg } = useOrg();
  const { data, isLoading, error } = useServices(currentOrg?.id);

  const services = data?.services ?? [];
  const edges = data?.edges ?? [];

  return (
    <Page
      title="Services"
      subtitle="Topology discovered from traces, with resilience and observability scores."
    >
      {isLoading && (
        <div className="rounded-lg border border-[--color-border] p-8 text-sm text-[--color-muted]">
          Loading services…
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/5 p-4 text-sm text-red-500">
          Failed to load services: {(error as Error).message}
        </div>
      )}

      {!isLoading && !error && services.length === 0 && (
        <div className="rounded-lg border border-dashed border-[--color-border] p-8 text-sm text-[--color-muted]">
          No services discovered yet. Run recon (the agent's 01-recon stage) to
          populate the catalog from live traces.
        </div>
      )}

      {services.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-[--color-border]">
          <table className="w-full text-sm">
            <thead className="border-b border-[--color-border] text-left text-[--color-muted]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Service</th>
                <th className="px-4 py-2.5 font-medium">Depends on</th>
                <th className="px-4 py-2.5 text-right font-medium">Resilience</th>
                <th className="px-4 py-2.5 text-right font-medium">
                  Observability
                </th>
              </tr>
            </thead>
            <tbody>
              {services.map((s) => {
                const deps = dependencies(s.signoz_service_name, edges);
                return (
                  <tr
                    key={s.id}
                    className="border-b border-[--color-border] last:border-0"
                  >
                    <td className="px-4 py-2.5">
                      <span className="font-medium">{s.name}</span>
                      {isEntryPoint(s.signoz_service_name, edges) && (
                        <span className="ml-2 rounded border border-[--color-accent]/40 px-1.5 py-0.5 text-xs text-[--color-accent]">
                          entry point
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-[--color-muted]">
                      {deps.length ? deps.join(", ") : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      <Score value={s.resilience_score} />
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      <Score value={s.observability_score} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {services.length > 0 && (
        <p className="text-xs text-[--color-muted]">
          {services.length} services · {edges.length} dependencies. Scores are
          assigned once experiments run against each service.
        </p>
      )}
    </Page>
  );
}
