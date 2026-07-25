import { useEffect, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Page } from "@/app/page";
import { supabase } from "@/lib/supabase";
import { Card, Chip, Mono, Note, SectionHeading } from "@/ui/primitives";
import { AGENTS, type AgentIdT } from "@firedrill/shared";
import { AgentChip, StatusPill, agentColor, agentForEvent } from "@/ui/status";
import { eventMeta, summarizeEvent } from "./timeline";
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

const LIVE_STATUSES = new Set(["planned", "running", "observing", "auditing"]);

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
    // The status advances as the agent works; the timeline events arrive over
    // Realtime but the header row doesn't, so poll it while it's in flight.
    refetchInterval: (q) =>
      LIVE_STATUSES.has((q.state.data as ExperimentHeader | null)?.status ?? "")
        ? 5000
        : false,
  });

  const events = useLiveTimeline(id);
  // Done when a terminal event has landed OR the header status is terminal.
  // The event check is the reliable one: it arrives over Realtime the instant
  // the agent finishes, without waiting for the header poll, and it also covers
  // experiments whose status the agent left mid-pipeline.
  const finished = events.some((e) => e.type === "completed");
  const live = !finished && LIVE_STATUSES.has(experiment?.status ?? "");

  return (
    <Page
      title={experiment?.service?.name ?? "Experiment"}
      subtitle={experiment?.hypothesis}
      actions={experiment && <StatusPill status={experiment.status} />}
    >
      {experiment && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-faint">
          <Mono>{experiment.action_type}</Mono>
          <Chip>
            started {new Date(experiment.created_at).toLocaleTimeString()}
          </Chip>
          <Chip>
            {events.length} event{events.length === 1 ? "" : "s"}
          </Chip>
        </div>
      )}

      <section className="space-y-4">
        <SectionHeading
          title="Live timeline"
          hint="Written by the agent as it works, streamed here over Realtime."
        />

        {events.length === 0 ? (
          <Note icon="◷">Waiting for the agent to emit its first event…</Note>
        ) : (
          <Card padded={false} className="px-5 py-6">
            <ol className="relative">
              {/* The rail. Fades out at the bottom so an in-flight run reads as
                  unfinished rather than truncated. */}
              <span
                aria-hidden
                className="absolute left-[0.6875rem] top-2 bottom-2 w-px"
                style={{
                  background:
                    "linear-gradient(to bottom, var(--color-border-strong), var(--color-border) 85%, transparent)",
                }}
              />
              {events.map((e) => (
                <TimelineRow key={e.id} event={e} />
              ))}
              {live && <PendingRow lastType={events[events.length - 1]?.type} />}
            </ol>
          </Card>
        )}
      </section>

      <RemediationsPanel experimentId={id} />
    </Page>
  );
}

function TimelineRow({ event }: { event: TimelineEvent }) {
  const meta = eventMeta(event.type);
  const summary = summarizeEvent(event.type, event.body);
  // Every line of the story has an author. Where that author is one of the five
  // agents, name it — a run then reads as a hand-off between specialists rather
  // than as one anonymous process. Where it is a person (approval), show who,
  // because the human gate is a feature and not an implementation detail.
  const agent = agentForEvent(event.actor, event.type);

  return (
    <li className="fd-rise relative flex gap-4 pb-6 last:pb-0">
      <Node color={meta.color} glyph={meta.glyph} />

      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="font-medium" style={{ color: meta.color }}>
            {meta.label}
          </span>
          <span className="text-xs tabular-nums text-faint">
            {new Date(event.created_at).toLocaleTimeString()}
          </span>
          {agent ? (
            <AgentChip agent={agent} />
          ) : (
            <span className="text-xs text-faint">· {event.actor}</span>
          )}
        </div>

        {meta.emphasis ? (
          // The blind-spot moment (and its resolution) get a callout — this is
          // the sentence the whole product is built to produce.
          <p
            className="mt-2 rounded-lg border px-3 py-2 text-sm"
            style={{
              color: meta.color,
              borderColor: `color-mix(in oklch, ${meta.color} 28%, transparent)`,
              background: `color-mix(in oklch, ${meta.color} 9%, transparent)`,
            }}
          >
            {summary}
          </p>
        ) : (
          <p className="mt-1 text-sm leading-relaxed text-muted">
            {summary}
          </p>
        )}
      </div>
    </li>
  );
}

function Node({ color, glyph }: { color: string; glyph: string }) {
  return (
    <span
      aria-hidden
      className="relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[0.7rem]"
      style={{
        color,
        borderColor: `color-mix(in oklch, ${color} 35%, transparent)`,
        background: "var(--color-surface)",
        boxShadow: `0 0 12px -2px color-mix(in oklch, ${color} 70%, transparent)`,
      }}
    >
      {glyph}
    </span>
  );
}

/** Trailing "still working" node, so an in-flight run never looks stalled. */
// What happens next, given what happened last. A run takes minutes, and "the
// agent is still working…" for four of them reads as a hang; naming the agent
// that has the baton — and what it is doing — makes the wait legible.
const NEXT_UP: Record<string, { agent: AgentIdT; doing: string } | undefined> = {
  planned: { agent: "chaos", doing: "injecting the fault" },
  injected: { agent: "auditor", doing: "watching for impact" },
  impact_observed: { agent: "auditor", doing: "checking whether an alert fired" },
  alert_fired: { agent: "auditor", doing: "grading the detection" },
  alert_missed: { agent: "auditor", doing: "grading the detection" },
  audit: { agent: "remediation", doing: "working out what would have caught it" },
  approval: { agent: "remediation", doing: "writing the fix into SigNoz" },
};

function PendingRow({ lastType }: { lastType?: string }) {
  const next = lastType ? NEXT_UP[lastType] : undefined;
  const agent = next ? AGENTS[next.agent] : null;
  const color = agent ? agentColor(agent) : "var(--color-accent-hi)";

  return (
    <li className="relative flex gap-4">
      <span
        aria-hidden
        className="fd-breathe relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border bg-surface text-[0.7rem]"
        style={{
          color,
          borderColor: `color-mix(in oklch, ${color} 40%, transparent)`,
          boxShadow: `0 0 12px -2px ${color}`,
        }}
      >
        ◆
      </span>
      <span className="flex flex-wrap items-center gap-2 pt-0.5 text-sm text-faint">
        {agent && next ? (
          <>
            <AgentChip agent={agent} live />
            {next.doing}…
          </>
        ) : (
          "Working…"
        )}
      </span>
    </li>
  );
}

// Loads the existing events, then appends new ones over Realtime. Dedupes by id
// so a refetch and the live INSERT for the same row don't double.
//
// Realtime is treated as an accelerator, never as the source of truth. A
// fetch-once-then-append-forever timeline silently loses every event written
// while the socket was down — and it never recovers, because nothing refetches.
// Observed live: a run dropped impact_observed, alert_fired AND audit from the
// view while all three sat in the database, so a detected fault rendered as if
// the agent had gone straight from injecting to proposing fixes. On the demo
// centerpiece that is unacceptable, so we reconcile against the database:
//   - on every SUBSCRIBED (the initial one AND every reconnect — this is the
//     one that closes the dropped-socket hole),
//   - when the tab regains focus,
//   - and on a slow timer until the run signs off with `completed`, which
//     covers a socket that stays open but silently drops a message.
function useLiveTimeline(experimentId: string): TimelineEvent[] {
  const [events, setEvents] = useState<TimelineEvent[]>([]);

  useEffect(() => {
    let cancelled = false;

    // Merge rather than replace: an event may have arrived over Realtime that a
    // lagging read hasn't caught up to yet, and dropping it would make the
    // timeline flicker backwards.
    const merge = (rows: TimelineEvent[]) =>
      setEvents((prev) => {
        const byId = new Map(prev.map((e) => [e.id, e]));
        for (const r of rows) byId.set(r.id, r);
        return [...byId.values()].sort((a, b) =>
          a.created_at.localeCompare(b.created_at),
        );
      });

    const reconcile = async () => {
      const { data } = await supabase
        .from("experiment_events")
        .select("id, type, actor, body, created_at")
        .eq("experiment_id", experimentId)
        .order("created_at", { ascending: true });
      if (!cancelled && data) merge(data as TimelineEvent[]);
    };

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
      .subscribe((status) => {
        if (status === "SUBSCRIBED") void reconcile();
      });

    const onFocus = () => {
      if (document.visibilityState === "visible") void reconcile();
    };
    document.addEventListener("visibilitychange", onFocus);

    // Stops itself once the run is over, so a finished experiment left open in
    // a tab isn't polling the database forever.
    const timer = setInterval(() => {
      setEvents((prev) => {
        if (!prev.some((e) => e.type === "completed")) void reconcile();
        return prev;
      });
    }, 15_000);

    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onFocus);
      supabase.removeChannel(channel);
    };
  }, [experimentId]);

  return events;
}
