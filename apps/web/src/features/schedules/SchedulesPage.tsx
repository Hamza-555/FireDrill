// Recurring drills — "attack these services, this often, from now on".
//
// The cadence model is one number (interval_minutes) plus the next due time,
// not a cron expression. Cron is a poor thing to put in front of someone who
// wants "nightly at 2am": it needs a parser, and a typo turns a nightly drill
// into a per-minute one that injects real faults. The presets below translate
// into that one number, and the agent only ever asks "is next_run_at in the
// past".
//
// The selection uses the same hook as the one-click button, so a schedule can
// never offer a (service, fault) pair the manual path would grey out — that
// would fire forever and produce nothing.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { selectionPlaybook, type ActionType } from "@firedrill/shared";
import { Page } from "@/app/page";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { Button, Card, Chip, Note, SectionHeading, Spinner } from "@/ui/primitives";
import { MultiSelect } from "@/features/audit/MultiSelect";
import { useChaosSelection } from "@/features/audit/useChaosSelection";

interface ScheduleRow {
  id: string;
  name: string;
  playbook: { spec?: { targets?: { services?: string[] | "*" }; plan?: { actions?: string[]; max_experiments?: number } } };
  interval_minutes: number;
  next_run_at: string;
  enabled: boolean;
  last_run_at: string | null;
  last_skip_reason: string | null;
}

// Presets, not a free-text field. Each is an interval plus how to pick the
// first due time. The 30-minute floor is deliberate: a drill takes minutes and
// injects real faults, so anything tighter would stack skips.
const CADENCES = [
  { id: "30m", label: "Every 30 minutes", minutes: 30 },
  { id: "1h", label: "Hourly", minutes: 60 },
  { id: "6h", label: "Every 6 hours", minutes: 360 },
  { id: "daily", label: "Daily", minutes: 1440, atHour: true },
  { id: "weekly", label: "Weekly", minutes: 10080, atHour: true },
] as const;

type CadenceId = (typeof CADENCES)[number]["id"];

/** First due time: the next occurrence of `hour:00` for daily/weekly, else now + interval. */
function firstDue(cadence: CadenceId, hour: number): Date {
  const c = CADENCES.find((x) => x.id === cadence)!;
  const now = new Date();
  if (!("atHour" in c && c.atHour)) {
    return new Date(now.getTime() + c.minutes * 60_000);
  }
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next;
}

function describeCadence(minutes: number, nextRunAt: string): string {
  const c = CADENCES.find((x) => x.minutes === minutes);
  const at = new Date(nextRunAt);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (!c) return `Every ${minutes} minutes`;
  if ("atHour" in c && c.atHour) return `${c.label} at ${time}`;
  return c.label;
}

function useSchedules(orgId: string | undefined) {
  return useQuery({
    queryKey: ["schedules", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<ScheduleRow[]> => {
      const { data, error } = await supabase
        .from("schedules")
        .select(
          "id, name, playbook, interval_minutes, next_run_at, enabled, last_run_at, last_skip_reason",
        )
        .eq("org_id", orgId!)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as ScheduleRow[];
    },
  });
}

export function SchedulesPage() {
  const { session } = useAuth();
  const { currentOrg } = useOrg();
  const orgId = currentOrg?.id;
  const qc = useQueryClient();
  const canEdit = currentOrg?.role === "admin" || currentOrg?.role === "operator";

  const { data: schedules = [], isLoading, error } = useSchedules(orgId);

  useEffect(() => {
    if (!orgId) return;
    const channel = supabase
      .channel(`schedules:${orgId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "schedules", filter: `org_id=eq.${orgId}` },
        () => qc.invalidateQueries({ queryKey: ["schedules", orgId] }),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [orgId, qc]);

  const toggle = useMutation({
    mutationFn: async (v: { id: string; enabled: boolean }) => {
      const { error } = await supabase
        .from("schedules")
        .update({ enabled: v.enabled, updated_at: new Date().toISOString() })
        .eq("id", v.id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["schedules", orgId] }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("schedules").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["schedules", orgId] }),
  });

  return (
    <Page
      title="Schedules"
      subtitle="Recurring drills. The agent launches these on its own, through the same pipeline the manual button uses — so 'it attacked our system overnight' is something you can check rather than claim."
    >
      {isLoading && <Note>Loading…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}

      {canEdit && <ScheduleForm orgId={orgId} userId={session?.user.id} />}

      <section className="space-y-3">
        <SectionHeading title="Active schedules" count={schedules.length} />

        {schedules.length === 0 && !isLoading && (
          <Note icon="◷">
            No schedules yet. A drill runs on demand until you create one.
          </Note>
        )}

        {schedules.map((s) => {
          const targets = s.playbook?.spec?.targets?.services;
          const actions = s.playbook?.spec?.plan?.actions ?? [];
          return (
            <Card key={s.id} className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
                {s.enabled ? (
                  <Chip className="border-ok/40 text-ok">enabled</Chip>
                ) : (
                  <Chip className="border-faint/40 text-faint">paused</Chip>
                )}
                {canEdit && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => toggle.mutate({ id: s.id, enabled: !s.enabled })}
                    >
                      {s.enabled ? "Pause" : "Resume"}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => remove.mutate(s.id)}>
                      Delete
                    </Button>
                  </>
                )}
              </div>

              <div className="text-sm text-muted">
                {describeCadence(s.interval_minutes, s.next_run_at)} ·{" "}
                {Array.isArray(targets) && targets.length
                  ? targets.join(", ")
                  : "all attackable services"}
                {actions.length ? ` · ${actions.join(", ")}` : " · all fault types"}
              </div>

              <div className="flex flex-wrap gap-4 text-xs text-faint">
                <span>
                  Next: {s.enabled ? new Date(s.next_run_at).toLocaleString() : "—"}
                </span>
                <span>
                  Last: {s.last_run_at ? new Date(s.last_run_at).toLocaleString() : "never"}
                </span>
              </div>

              {s.last_skip_reason && (
                <p className="text-xs text-warn">{s.last_skip_reason}</p>
              )}
            </Card>
          );
        })}
      </section>

      {!canEdit && (
        <p className="text-xs text-faint">
          You're a <code>viewer</code> — creating a schedule launches real chaos,
          so it needs the operator or admin role.
        </p>
      )}
    </Page>
  );
}

function ScheduleForm({
  orgId,
  userId,
}: {
  orgId: string | undefined;
  userId: string | undefined;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [services, setServices] = useState<string[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [cadence, setCadence] = useState<CadenceId>("daily");
  const [hour, setHour] = useState(2);
  const [maxExperiments, setMaxExperiments] = useState(2);
  const [err, setErr] = useState<string | null>(null);

  const { serviceOptions, actionOptions, runnablePairs } = useChaosSelection(
    orgId,
    services,
    actions,
  );

  const due = useMemo(() => firstDue(cadence, hour), [cadence, hour]);
  const showsHour = CADENCES.find((c) => c.id === cadence)?.id === "daily" ||
    CADENCES.find((c) => c.id === cadence)?.id === "weekly";

  const create = useMutation({
    mutationFn: async () => {
      if (!orgId) throw new Error("no organization selected");
      const minutes = CADENCES.find((c) => c.id === cadence)!.minutes;
      const { error } = await supabase.from("schedules").insert({
        org_id: orgId,
        name: name.trim(),
        // Same builder the one-click button uses, tagged so a run made by a
        // schedule is traceable back to it.
        playbook: selectionPlaybook({
          services,
          actions: actions as ActionType[],
          maxExperiments,
          name: name.trim() || "scheduled-drill",
          description: `Recurring drill launched by the "${name.trim()}" schedule.`,
          tags: ["scheduled"],
        }),
        interval_minutes: minutes,
        next_run_at: due.toISOString(),
        created_by: userId ?? null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      setName("");
      setErr(null);
      qc.invalidateQueries({ queryKey: ["schedules", orgId] });
    },
    onError: (e) => setErr((e as Error).message),
  });

  const valid = name.trim().length > 0 && runnablePairs > 0;

  return (
    <section className="space-y-3">
      <SectionHeading
        title="New schedule"
        hint="The agent must be running for a schedule to fire — it is the process that watches the clock."
      />
      <Card className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[0.7rem] font-medium uppercase tracking-[0.08em] text-faint">
              Name
            </span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nightly resilience drill"
              className="w-64 rounded-lg border border-border bg-elevated px-3 py-2 text-sm outline-none focus:border-accent"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[0.7rem] font-medium uppercase tracking-[0.08em] text-faint">
              Cadence
            </span>
            <select
              value={cadence}
              onChange={(e) => setCadence(e.target.value as CadenceId)}
              className="rounded-lg border border-border bg-elevated px-3 py-2 text-sm outline-none focus:border-accent"
            >
              {CADENCES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>

          {showsHour && (
            <label className="flex flex-col gap-1">
              <span className="text-[0.7rem] font-medium uppercase tracking-[0.08em] text-faint">
                At hour
              </span>
              <select
                value={hour}
                onChange={(e) => setHour(Number(e.target.value))}
                className="rounded-lg border border-border bg-elevated px-3 py-2 text-sm outline-none focus:border-accent"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}:00
                  </option>
                ))}
              </select>
            </label>
          )}

          <MultiSelect
            label="Attack services"
            emptyMeans="All discovered"
            options={serviceOptions}
            selected={services}
            onChange={setServices}
          />
          <MultiSelect
            label="Fault types"
            emptyMeans="All types"
            options={actionOptions}
            selected={actions}
            onChange={setActions}
          />

          <label className="flex flex-col gap-1">
            <span className="text-[0.7rem] font-medium uppercase tracking-[0.08em] text-faint">
              Experiments
            </span>
            <select
              value={maxExperiments}
              onChange={(e) => setMaxExperiments(Number(e.target.value))}
              className="rounded-lg border border-border bg-elevated px-3 py-2 text-sm outline-none focus:border-accent"
            >
              {[1, 2, 3, 4, 6].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          <Button
            variant="primary"
            onClick={() => create.mutate()}
            disabled={!valid || create.isPending}
          >
            {create.isPending && <Spinner />}
            Create schedule
          </Button>
        </div>

        <p className="text-sm text-muted">
          {runnablePairs === 0 ? (
            <span className="text-danger">
              That combination has no runnable experiment — widen the selection.
            </span>
          ) : (
            <>
              Up to {Math.min(maxExperiments, runnablePairs)} experiment
              {Math.min(maxExperiments, runnablePairs) === 1 ? "" : "s"} per run,
              chosen from {runnablePairs} runnable combination
              {runnablePairs === 1 ? "" : "s"}. First run{" "}
              <strong className="font-semibold text-fg">
                {due.toLocaleString()}
              </strong>
              .
            </>
          )}
        </p>

        {err && <Note tone="error">{err}</Note>}
      </Card>
    </section>
  );
}
