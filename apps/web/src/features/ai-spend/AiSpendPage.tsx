import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";

interface SpendRow {
  stage: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  created_at: string;
}

function useSpend(orgId: string | undefined) {
  return useQuery({
    queryKey: ["ai-spend", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<SpendRow[]> => {
      const { data, error } = await supabase
        .from("ai_spend")
        .select("stage, tokens_in, tokens_out, cost_usd, created_at")
        .eq("org_id", orgId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as SpendRow[];
    },
  });
}

export function AiSpendPage() {
  const { currentOrg } = useOrg();
  const orgId = currentOrg?.id;
  const qc = useQueryClient();
  const { data: rows = [], isLoading, error } = useSpend(orgId);

  // The dashboard ticks up live as the agent burns tokens.
  useEffect(() => {
    if (!orgId) return;
    const channel = supabase
      .channel(`ai_spend:${orgId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "ai_spend",
          filter: `org_id=eq.${orgId}`,
        },
        () => qc.invalidateQueries({ queryKey: ["ai-spend", orgId] }),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [orgId, qc]);

  const totalCost = rows.reduce((n, r) => n + Number(r.cost_usd ?? 0), 0);
  const totalIn = rows.reduce((n, r) => n + (r.tokens_in ?? 0), 0);
  const totalOut = rows.reduce((n, r) => n + (r.tokens_out ?? 0), 0);

  const byStage = groupByStage(rows);

  return (
    <Page
      title="AI Spend"
      subtitle="What the agent's own reasoning cost — rolled up from the gen_ai.* spans, so it agrees with SigNoz by construction."
    >
      {isLoading && <Note>Loading spend…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}
      {!isLoading && !error && rows.length === 0 && (
        <Note>
          No AI spend recorded yet. Every LLM call in the pipeline goes through
          withLLMSpan and lands here.
        </Note>
      )}

      {rows.length > 0 && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Total cost" value={`$${totalCost.toFixed(4)}`} accent />
            <Stat label="LLM calls" value={rows.length.toLocaleString()} />
            <Stat label="Tokens in" value={totalIn.toLocaleString()} />
            <Stat label="Tokens out" value={totalOut.toLocaleString()} />
          </div>

          <div className="overflow-x-auto rounded-lg border border-[--color-border]">
            <table className="w-full text-sm">
              <thead className="border-b border-[--color-border] text-left text-[--color-muted]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Stage</th>
                  <th className="px-4 py-2.5 font-medium">Calls</th>
                  <th className="px-4 py-2.5 font-medium">Tokens (in / out)</th>
                  <th className="px-4 py-2.5 text-right font-medium">Cost</th>
                </tr>
              </thead>
              <tbody>
                {byStage.map((s) => (
                  <tr
                    key={s.stage}
                    className="border-b border-[--color-border] last:border-0 hover:bg-[--color-surface]"
                  >
                    <td className="px-4 py-2.5">
                      <code className="text-xs">{s.stage || "—"}</code>
                    </td>
                    <td className="px-4 py-2.5 text-[--color-muted]">{s.calls}</td>
                    <td className="px-4 py-2.5 text-[--color-muted]">
                      {s.tokens_in.toLocaleString()} / {s.tokens_out.toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-right">${s.cost.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Page>
  );
}

interface StageAgg {
  stage: string;
  calls: number;
  tokens_in: number;
  tokens_out: number;
  cost: number;
}

function groupByStage(rows: SpendRow[]): StageAgg[] {
  const map = new Map<string, StageAgg>();
  for (const r of rows) {
    const cur =
      map.get(r.stage) ??
      { stage: r.stage, calls: 0, tokens_in: 0, tokens_out: 0, cost: 0 };
    cur.calls += 1;
    cur.tokens_in += r.tokens_in ?? 0;
    cur.tokens_out += r.tokens_out ?? 0;
    cur.cost += Number(r.cost_usd ?? 0);
    map.set(r.stage, cur);
  }
  return [...map.values()].sort((a, b) => a.stage.localeCompare(b.stage));
}

function Stat({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-lg border border-[--color-border] p-4">
      <div className="text-xs text-[--color-muted]">{label}</div>
      <div
        className={`mt-1 text-2xl font-semibold tabular-nums ${
          accent ? "text-[--color-accent]" : ""
        }`}
      >
        {value}
      </div>
    </div>
  );
}

function Note({ children, tone }: { children: React.ReactNode; tone?: "error" }) {
  const cls =
    tone === "error"
      ? "border-red-500/40 bg-red-500/5 text-red-500"
      : "border-dashed border-[--color-border] text-[--color-muted]";
  return <div className={`rounded-lg border p-8 text-sm ${cls}`}>{children}</div>;
}
