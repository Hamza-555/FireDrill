import { useEffect, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Page } from "@/app/page";
import { supabase } from "@/lib/supabase";
import { StatusBadge, EVENT_META, summarizeEvent } from "./timeline";
import { RemediationsPanel } from "./remediations";

/**
 * THE DEMO CENTERPIECE.
 *
 * Renders experiment_events as a live timeline via Supabase Realtime: the agent
 * writes events as it works (planned -> injected -> impact_observed ->
 * alert_fired | alert_missed -> audit -> remediation_proposed -> approval ->
 * remediation_applied -> completed) and they appear here without a refresh.
 */

interface TimelineEvent {
  id: string;
  type: string;
  actor: string;
  body: Record<string, unknown>;
  created_at: string;
}

interface ExperimentHeader {
  id: string;
  hypothesis: string;
  action_type: string;
  status: string;
  created_at: string;
  service: { name: string } | null;
}

export function ExperimentDetailPage() {
  // strict:false — this route sits under a pathless layout route.
  const { experimentId } = useParams({ strict: false });
  const id = experimentId as string;

  const { data: experiment } = useQuery({
    queryKey: ["experiment", id],
    queryFn: async (): Promise<ExperimentHeader | null> => {
      const { data, error } = await supabase
        .from("experiments")
        .select("id, hypothesis, action_type, status, created_at, service:services(name)")
        .eq("id", id)
        .single();
      if (error) throw error;
      return data as unknown as ExperimentHeader;
    },
  });

  const events = useLiveTimeline(id);

  return (
    <Page
      title={experiment?.service?.name ? `Experiment · ${experiment.service.name}` : "Experiment"}
      subtitle={experiment?.hypothesis ?? id}
      actions={experiment && <StatusBadge status={experiment.status} />}
    >
      {experiment && (
        <div className="flex gap-2 text-xs text-[--color-muted]">
          <code>{experiment.action_type}</code>
          <span>·</span>
          <span>started {new Date(experiment.created_at).toLocaleString()}</span>
        </div>
      )}

      {events.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[--color-border] p-8 text-sm text-[--color-muted]">
          Waiting for the agent to emit events…
        </div>
      ) : (
        <ol className="relative ml-3 border-l border-[--color-border]">
          {events.map((e) => {
            const meta = EVENT_META[e.type] ?? {
              label: e.type,
              icon: "•",
              tone: "text-[--color-muted]",
            };
            return (
              <li key={e.id} className="mb-5 ml-6">
                <span
                  className={`absolute -left-3 flex h-6 w-6 items-center justify-center rounded-full bg-[--color-surface] ${meta.tone}`}
                >
                  {meta.icon}
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-medium">{meta.label}</span>
                  <span className="text-xs text-[--color-muted]">
                    {new Date(e.created_at).toLocaleTimeString()} · {e.actor}
                  </span>
                </div>
                <p className="mt-0.5 text-sm text-[--color-muted]">
                  {summarizeEvent(e.type, e.body)}
                </p>
              </li>
            );
          })}
        </ol>
      )}

      <RemediationsPanel experimentId={id} />
    </Page>
  );
}

// Loads the existing events once, then appends new ones over Realtime. Dedupes
// by id so the initial fetch and the live INSERT for the same row don't double.
function useLiveTimeline(experimentId: string): TimelineEvent[] {
  const [events, setEvents] = useState<TimelineEvent[]>([]);

  useEffect(() => {
    let cancelled = false;

    supabase
      .from("experiment_events")
      .select("id, type, actor, body, created_at")
      .eq("experiment_id", experimentId)
      .order("created_at", { ascending: true })
      .then(({ data }) => {
        if (!cancelled && data) setEvents(data as TimelineEvent[]);
      });

    const channel = supabase
      .channel(`experiment_events:${experimentId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "experiment_events",
          filter: `experiment_id=eq.${experimentId}`,
        },
        (payload) => {
          const row = payload.new as TimelineEvent;
          setEvents((prev) =>
            prev.some((e) => e.id === row.id) ? prev : [...prev, row],
          );
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [experimentId]);

  return events;
}
