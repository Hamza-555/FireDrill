import { useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";
import { Button, Card, Mono, SectionHeading, Spinner } from "@/ui/primitives";
import { ApprovalPill } from "@/ui/status";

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

  const awaiting = rems.filter((r) => r.approval_state === "pending").length;

  return (
    <section className="space-y-4">
      <SectionHeading
        title="Proposed fixes"
        hint={
          awaiting
            ? "Approve and the agent writes it — into SigNoz, or into n8n when the gap is one SigNoz cannot cover."
            : "Everything proposed for this experiment has been decided."
        }
        count={rems.length}
      />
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
        <p className="text-xs text-faint">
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
  // A config_suggestion is a recommendation for the team's own code — there is
  // no SigNoz write behind it, so it must not borrow the language of one.
  const advisory = rem.action_type === "config_suggestion";
  // A watchdog IS a real write, but into n8n, not SigNoz. Saying "Live in
  // SigNoz" would be a claim you can disprove by opening SigNoz — and the
  // whole point of this fix is that SigNoz structurally cannot host it.
  const outOfBand = rem.action_type === "create_watchdog";

  return (
    // A fix awaiting a decision is the only thing on this page that needs the
    // operator to act, so it's the only card that glows.
    <Card glow={isPending && canApprove}>
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Mono>{rem.action_type}</Mono>
            <ApprovalPill
              state={rem.approval_state}
              size="sm"
              advisory={advisory}
              outOfBand={outOfBand}
            />
          </div>
          <p className="mt-2 text-sm leading-relaxed text-fg">
            {summarizePayload(rem.action_type, rem.payload)}
          </p>
          <ResultLine rem={rem} />
        </div>

        {isPending && canApprove && (
          <div className="flex shrink-0 gap-2">
            <Button
              variant="success"
              size="sm"
              onClick={onApprove}
              disabled={pending}
            >
              {pending && <Spinner />}
              Approve
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={onReject}
              disabled={pending}
            >
              Reject
            </Button>
          </div>
        )}
      </div>

      {inFlight && (
        <div className="mt-3 flex items-center gap-2 border-t border-border pt-3 text-xs text-accent-hi">
          <Spinner />
          {advisory
            ? "Approved — recording the decision…"
            : outOfBand
              ? "Approved — the agent is creating the watchdog in n8n…"
              : "Approved — the agent is writing this into SigNoz…"}
        </div>
      )}
    </Card>
  );
}

function ResultLine({ rem }: { rem: RemediationRow }) {
  if (rem.approval_state === "applied" && rem.result) {
    const res = rem.result as Record<string, any>;
    if (rem.action_type === "create_watchdog") {
      return (
        <p className="mt-2 text-xs text-ok">
          {res.active === false ? "Created (inactive) in n8n" : "Live in n8n"} —
          watching SigNoz from outside the telemetry pipeline
          {res.url ? (
            <>
              {" — "}
              <a
                href={String(res.url)}
                target="_blank"
                rel="noreferrer noopener"
                className="underline underline-offset-2"
              >
                open workflow ↗
              </a>
            </>
          ) : null}
        </p>
      );
    }
    if (res.url) {
      return (
        <p className="mt-2 text-xs text-ok">
          Created in SigNoz —{" "}
          <a
            href={String(res.url)}
            target="_blank"
            rel="noreferrer noopener"
            className="underline underline-offset-2"
          >
            open dashboard ↗
          </a>
        </p>
      );
    }
    // Advisory fixes carry `note`, not an alert/dashboard identity: nothing was
    // created, so say what actually happened rather than claiming a write.
    if (rem.action_type === "config_suggestion") {
      return (
        <p className="mt-2 text-xs text-faint">
          Accepted as a recommendation — no SigNoz change; this one is for your
          codebase.
        </p>
      );
    }
    const label = res.alert_name ?? res.dashboard_title ?? "applied";
    return (
      <p className="mt-2 text-xs text-ok">
        Created in SigNoz — {String(label)}
      </p>
    );
  }
  if (rem.approval_state === "failed") {
    const err = (rem.result as Record<string, any>)?.error ?? "unknown error";
    return (
      <p className="mt-2 text-xs text-danger">Failed: {String(err)}</p>
    );
  }
  return null;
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
    case "create_watchdog":
      return `Watchdog "${p.watchdog_name}" in n8n — check every ${p.every_minutes}m that at least ${p.min_spans} span(s) arrived in the last ${p.lookback_minutes}m`;
    default:
      return actionType;
  }
}
