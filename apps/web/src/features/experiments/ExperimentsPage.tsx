import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { StatusBadge } from "./timeline";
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

  return (
    <Page
      title="Experiments"
      subtitle="Chaos experiments the agent designed, ran, and audited."
    >
      <div className="mb-6">
        <RunAuditButton />
      </div>

      {isLoading && <Note>Loading experiments…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}
      {!isLoading && !error && experiments.length === 0 && (
        <Note>No experiments yet. The agent's plan stage creates them from the topology.</Note>
      )}

      {experiments.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-[--color-border]">
          <table className="w-full text-sm">
            <thead className="border-b border-[--color-border] text-left text-[--color-muted]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Service</th>
                <th className="px-4 py-2.5 font-medium">Action</th>
                <th className="px-4 py-2.5 font-medium">Hypothesis</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Created</th>
              </tr>
            </thead>
            <tbody>
              {experiments.map((e) => (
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
                      {e.service?.name ?? "—"}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5">
                    <code className="text-xs">{e.action_type}</code>
                  </td>
                  <td className="max-w-md truncate px-4 py-2.5 text-[--color-muted]">
                    {e.hypothesis}
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={e.status} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-[--color-muted]">
                    {new Date(e.created_at).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

function Note({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone?: "error";
}) {
  const cls =
    tone === "error"
      ? "border-red-500/40 bg-red-500/5 text-red-500"
      : "border-dashed border-[--color-border] text-[--color-muted]";
  return <div className={`rounded-lg border p-8 text-sm ${cls}`}>{children}</div>;
}
