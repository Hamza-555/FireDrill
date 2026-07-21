import { useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";

/**
 * The human-in-the-loop approval control.
 *
 * The agent proposes remediations (approval_state=pending). An admin/operator
 * approves here → we flip approval_state to 'approved'; the agent server (which
 * subscribes to remediations over Realtime) then executes the fix against the
 * SigNoz write API and flips it to 'applied'/'failed', writing `result`. Those
 * transitions stream back here live, so the card walks pending → approved →
 * applied without a refresh. RLS ("remediations: operator approve", migration
 * 0005) enforces the role server-side; the UI gate is just courtesy.
 */
interface RemediationRow {
  id: string;
  finding_id: string;
  action_type: string;
  payload: Record<string, unknown>;
  approval_state: string;
  result: Record<string, unknown> | null;
  created_at: string;
}

function useRemediations(experimentId: string) {
  return useQuery({
    queryKey: ["remediations", experimentId],
    queryFn: async (): Promise<RemediationRow[]> => {
      const { data: findings, error: fErr } = await supabase
        .from("findings")
        .select("id")
        .eq("experiment_id", experimentId);
      if (fErr) throw fErr;
      const ids = (findings ?? []).map((f) => f.id);
      if (!ids.length) return [];
      const { data, error } = await supabase
        .from("remediations")
        .select("id, finding_id, action_type, payload, approval_state, result, created_at")
        .in("finding_id", ids)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as RemediationRow[];
    },
  });
}

export function RemediationsPanel({ experimentId }: { experimentId: string }) {
  const qc = useQueryClient();
  const { session } = useAuth();
  const { currentOrg } = useOrg();
  const canApprove =
    currentOrg?.role === "admin" || currentOrg?.role === "operator";

  const { data: rems = [], isLoading } = useRemediations(experimentId);

  // Reflect the agent's applied/failed writes (and any newly proposed fix)
  // without a refresh.
  useEffect(() => {
    const channel = supabase
      .channel(`remediations:${experimentId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "remediations" },
        () => qc.invalidateQueries({ queryKey: ["remediations", experimentId] }),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [experimentId, qc]);

  const decide = useMutation({
    mutationFn: async (v: { id: string; state: "approved" | "rejected" }) => {
      const { error } = await supabase
        .from("remediations")
        .update({
          approval_state: v.state,
          approved_by: session?.user.id ?? null,
        })
        .eq("id", v.id);
      if (error) throw error;
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ["remediations", experimentId] }),
  });

  if (isLoading || rems.length === 0) return null; // nothing proposed yet

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[--color-muted]">
        Proposed fixes
      </h2>
      <div className="space-y-3">
        {rems.map((r) => (
          <RemediationCard
            key={r.id}
            rem={r}
            canApprove={canApprove}
            pending={decide.isPending && decide.variables?.id === r.id}
            onApprove={() => decide.mutate({ id: r.id, state: "approved" })}
            onReject={() => decide.mutate({ id: r.id, state: "rejected" })}
          />
        ))}
      </div>
      {!canApprove && (
        <p className="text-xs text-[--color-muted]">
          You're a <code>viewer</code> — approving a fix requires the operator or
          admin role.
        </p>
      )}
    </section>
  );
}

function RemediationCard({
  rem,
  canApprove,
  pending,
  onApprove,
  onReject,
}: {
  rem: RemediationRow;
  canApprove: boolean;
  pending: boolean;
  onApprove: () => void;
  onReject: () => void;
}) {
  const isPending = rem.approval_state === "pending";
  const inFlight = rem.approval_state === "approved"; // approved, awaiting agent

  return (
    <div className="rounded-lg border border-[--color-border] p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <code className="text-xs">{rem.action_type}</code>
            <ApprovalBadge state={rem.approval_state} />
          </div>
          <p className="mt-1 text-sm text-[--color-fg]">
            {summarizePayload(rem.action_type, rem.payload)}
          </p>
          <ResultLine rem={rem} />
        </div>

        {isPending && canApprove && (
          <div className="flex shrink-0 gap-2">
            <button
              onClick={onApprove}
              disabled={pending}
              className="rounded-md border border-green-500/40 px-3 py-1.5 text-xs font-medium text-green-500 hover:bg-green-500/10 disabled:opacity-50"
            >
              {pending ? "…" : "Approve"}
            </button>
            <button
              onClick={onReject}
              disabled={pending}
              className="rounded-md border border-[--color-border] px-3 py-1.5 text-xs text-[--color-muted] hover:text-[--color-fg] disabled:opacity-50"
            >
              Reject
            </button>
          </div>
        )}
      </div>

      {inFlight && (
        <p className="mt-2 text-xs text-blue-500">
          Approved — the agent is applying this in SigNoz…
        </p>
      )}
    </div>
  );
}

function ResultLine({ rem }: { rem: RemediationRow }) {
  if (rem.approval_state === "applied" && rem.result) {
    const res = rem.result as Record<string, any>;
    if (res.url) {
      return (
        <p className="mt-1 text-xs text-green-500">
          Created in SigNoz —{" "}
          <a
            href={String(res.url)}
            target="_blank"
            rel="noreferrer noopener"
            className="underline"
          >
            open dashboard
          </a>
        </p>
      );
    }
    const label =
      res.alert_name ?? res.dashboard_title ?? res.note ?? "applied";
    return (
      <p className="mt-1 text-xs text-green-500">Created in SigNoz — {String(label)}</p>
    );
  }
  if (rem.approval_state === "failed") {
    const err = (rem.result as Record<string, any>)?.error ?? "unknown error";
    return <p className="mt-1 text-xs text-[--color-danger]">Failed: {String(err)}</p>;
  }
  return null;
}

const STATE_TONE: Record<string, string> = {
  pending: "border-amber-500/40 text-amber-500",
  approved: "border-blue-500/40 text-blue-500",
  applied: "border-green-500/40 text-green-500",
  failed: "border-red-500/40 text-red-500",
  rejected: "border-[--color-border] text-[--color-muted]",
};

function ApprovalBadge({ state }: { state: string }) {
  const tone = STATE_TONE[state] ?? "border-[--color-border] text-[--color-muted]";
  return (
    <span className={`rounded border px-1.5 py-0.5 text-xs ${tone}`}>{state}</span>
  );
}

function summarizePayload(
  actionType: string,
  payload: Record<string, unknown>,
): string {
  const p = payload as Record<string, any>;
  switch (actionType) {
    case "create_alert":
      return `Alert "${p.alert_name}" — fire when ${p.metric} ${p.operator} ${p.threshold} on ${p.service_name}`;
    case "create_dashboard": {
      const n = Array.isArray(p.panels) ? p.panels.length : 0;
      return `Dashboard "${p.dashboard_title}" — ${n} panel${n === 1 ? "" : "s"} for ${p.service_name}`;
    }
    case "config_suggestion":
      return p.title ?? "Configuration suggestion";
    default:
      return actionType;
  }
}
