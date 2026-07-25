import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { Card, Kpi, Note, SectionHeading } from "@/ui/primitives";
import { agentForSpendStage } from "@firedrill/shared";
import { STAGE, agentColor } from "@/ui/status";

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
  const maxCost = Math.max(...byStage.map((s) => s.cost), 0.0000001);

  return (
    <Page
      title="AI Spend"
      subtitle="What the agent's own reasoning cost, rolled up from its gen_ai.* spans — so this page agrees with SigNoz by construction."
    >
      {isLoading && <Note>Loading spend…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}
      {!isLoading && !error && rows.length === 0 && (
        <Note icon="◐">
          No AI spend recorded yet. Every LLM call in the pipeline goes through
          withLLMSpan and lands here.
        </Note>
      )}

      {rows.length > 0 && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Kpi label="Total cost" value={`$${totalCost.toFixed(4)}`} tone="accent" />
            <Kpi label="LLM calls" value={rows.length.toLocaleString()} />
            <Kpi label="Tokens in" value={compactNum(totalIn)} />
            <Kpi label="Tokens out" value={compactNum(totalOut)} />
          </div>

          <section className="space-y-4">
            <SectionHeading
              title="Cost by agent"
              hint="Which of the five is actually expensive to think with. Recon and Chaos are absent on purpose — neither calls a model."
            />
            <Card className="space-y-4">
              {byStage.map((s) => {
                const agent = agentForSpendStage(s.stage);
                const color = agent
                  ? agentColor(agent)
                  : (STAGE[normalizeStage(s.stage)]?.color ??
                    "var(--color-accent-hi)");
                const label =
                  agent?.name ??
                  STAGE[normalizeStage(s.stage)]?.label ??
                  s.stage;
                return (
                  <div key={s.stage} className="space-y-1.5">
                    <div className="flex items-baseline gap-2 text-sm">
                      <span className="font-medium" style={{ color }}>
                        {label}
                      </span>
                      <span className="font-mono text-xs text-faint">
                        {s.stage}
                      </span>
                      <span className="ml-auto tabular-nums">
                        ${s.cost.toFixed(4)}
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-elevated">
                      <div
                        className="h-full rounded-full transition-all duration-700"
                        style={{
                          width: `${Math.max(1.5, (s.cost / maxCost) * 100)}%`,
                          background: `linear-gradient(90deg, ${color}, color-mix(in oklch, ${color} 55%, transparent))`,
                          boxShadow: `0 0 16px -4px ${color}`,
                        }}
                      />
                    </div>
                    <div className="flex gap-3 text-xs text-faint">
                      <span className="tabular-nums">
                        {s.calls} call{s.calls === 1 ? "" : "s"}
                      </span>
                      <span className="tabular-nums">
                        {compactNum(s.tokens_in)} in / {compactNum(s.tokens_out)} out
                      </span>
                      <span className="ml-auto tabular-nums">
                        {((s.cost / totalCost) * 100).toFixed(0)}% of spend
                      </span>
                    </div>
                  </div>
                );
              })}
            </Card>
          </section>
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
  // Most expensive first — the bar chart's whole job is to show what dominates.
  return [...map.values()].sort((a, b) => b.cost - a.cost);
}

/**
 * ai_spend.stage is written as the pipeline filename ("02-plan", "05-audit"),
 * while the stage color/label map is keyed on the bare stage name. Strip the
 * ordering prefix so both agree without duplicating the table.
 */
function normalizeStage(stage: string): string {
  return stage.replace(/^\d+-/, "");
}

function compactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}
