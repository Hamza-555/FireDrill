import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { RealtimeChannel } from "@supabase/supabase-js";
import type { Playbook } from "@firedrill/shared";
import { supabase } from "@/lib/supabase";

/**
 * Launch an audit run and follow it.
 *
 * Inserting the audit_runs row is the easy half; the half that matters is not
 * leaving the operator staring at a dead screen afterwards. A run takes minutes
 * (plan, then each experiment's observation window), so we subscribe to the row
 * and surface stage + progress until the plan publishes an experiment id, then
 * jump to that experiment's live timeline where the story continues.
 *
 * Shared by the one-click CTA and the playbook editor so both behave
 * identically — the editor previously navigated away immediately and looked
 * like it had done nothing.
 */
export interface AuditRunState {
  running: boolean;
  stage: string | null;
  progress: { index: number; total: number } | null;
  error: string | null;
}

const IDLE: AuditRunState = {
  running: false,
  stage: null,
  progress: null,
  error: null,
};

export interface LaunchInput {
  orgId: string;
  userId: string | null;
  playbook: Playbook | null;
  playbookId?: string | null;
}

export function useAuditRun() {
  const navigate = useNavigate();
  const [state, setState] = useState<AuditRunState>(IDLE);
  const channelRef = useRef<RealtimeChannel | null>(null);

  const cleanup = useCallback(() => {
    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
      channelRef.current = null;
    }
  }, []);

  // Leaving the page mid-run must not leak the subscription.
  useEffect(() => cleanup, [cleanup]);

  const launch = useCallback(
    async (input: LaunchInput) => {
      setState({ ...IDLE, running: true, stage: "starting" });

      const { data, error } = await supabase
        .from("audit_runs")
        .insert({
          org_id: input.orgId,
          requested_by: input.userId,
          status: "requested",
          playbook: input.playbook,
          playbook_id: input.playbookId ?? null,
        })
        .select("id")
        .single();

      if (error || !data) {
        setState({
          ...IDLE,
          error: error?.message ?? "Failed to start the audit run.",
        });
        return null;
      }

      const runId = data.id as string;
      const channel = supabase
        .channel(`audit_run:${runId}`)
        .on(
          "postgres_changes",
          {
            event: "UPDATE",
            schema: "public",
            table: "audit_runs",
            filter: `id=eq.${runId}`,
          },
          (payload) => {
            const row = payload.new as {
              stage: string | null;
              status: string;
              experiment_id: string | null;
              current_index: number | null;
              total_experiments: number | null;
              error: string | null;
            };

            setState((s) => ({
              ...s,
              stage: row.stage,
              progress: row.total_experiments
                ? {
                    index: (row.current_index ?? 0) + 1,
                    total: row.total_experiments,
                  }
                : s.progress,
            }));

            if (row.experiment_id) {
              cleanup();
              void navigate({
                to: "/experiments/$experimentId",
                params: { experimentId: row.experiment_id },
              });
            } else if (row.status === "failed") {
              cleanup();
              setState({ ...IDLE, error: row.error ?? "The audit run failed." });
            }
          },
        )
        .subscribe();
      channelRef.current = channel;
      return runId;
    },
    [cleanup, navigate],
  );

  return { ...state, launch };
}
