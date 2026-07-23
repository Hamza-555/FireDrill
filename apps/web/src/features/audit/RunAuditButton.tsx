import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  EXPERIMENT_LIBRARY,
  capabilityMap,
  selectionPlaybook,
  type ActionType,
} from "@firedrill/shared";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";
import { MultiSelect, type MultiSelectOption } from "./MultiSelect";
import { useAuditRun } from "./useAuditRun";

/**
 * One-click Audit — the primary CTA.
 *
 * Pick which services to attack and which fault types to use (both default to
 * "everything eligible"), then launch. The selection is encoded as an ad-hoc
 * Playbook on the audit_runs row; the agent picks it up over Realtime, plans
 * within that box, and runs each resulting experiment ONE AT A TIME.
 *
 * We watch this run's row and jump to the first experiment's live timeline as
 * soon as the plan publishes it — the rest of the batch streams into the same
 * run, with progress shown here. Role-gated to admin/operator (RLS enforces it
 * server-side too); a run injects real chaos.
 */
export function RunAuditButton() {
  const { session } = useAuth();
  const { currentOrg } = useOrg();
  const [services, setServices] = useState<string[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const { running, stage, progress, error, launch } = useAuditRun();

  const canRun =
    currentOrg?.role === "admin" || currentOrg?.role === "operator";

  // Discovered services — the same catalog recon persisted, so the choices
  // here are exactly what the agent can actually target.
  const { data: discovered = [] } = useQuery({
    queryKey: ["audit-services", currentOrg?.id],
    enabled: !!currentOrg?.id && canRun,
    queryFn: async (): Promise<string[]> => {
      const { data, error: qErr } = await supabase
        .from("services")
        .select("signoz_service_name")
        .eq("org_id", currentOrg!.id)
        .order("signoz_service_name");
      if (qErr) throw qErr;
      return (data ?? []).map((r: { signoz_service_name: string }) => r.signoz_service_name);
    },
  });

  // The Experiment Library intersected with what's deployed. Infra services
  // (flagd, load-generator…) are already excluded by capabilityMap.
  const capabilities = useMemo(() => capabilityMap(discovered), [discovered]);

  const serviceOptions: MultiSelectOption[] = useMemo(() => {
    // A service is attackable if ANY catalogued fault can run against it.
    const attackable = new Set(Object.values(capabilities).flat());
    return discovered.map((name) => ({
      value: name,
      label: name,
      disabled: !attackable.has(name),
      disabledReason: "No chaos action supports this service (infra or unsupported).",
    }));
  }, [discovered, capabilities]);

  // Fault types, narrowed by the current service selection: picking a service
  // with no error-injection flag should grey out "errors" rather than let you
  // choose it and quietly get nothing.
  const actionOptions: MultiSelectOption[] = useMemo(() => {
    const scope = services.length ? services : discovered;
    return EXPERIMENT_LIBRARY.map((t) => {
      const targets = (capabilities[t.action_type] ?? []).filter((s) =>
        scope.includes(s),
      );
      return {
        value: t.action_type,
        label: t.title,
        hint: targets.length
          ? `${t.action_type} — ${targets.length} target${targets.length === 1 ? "" : "s"}`
          : undefined,
        disabled: targets.length === 0,
        disabledReason: `No selected service supports ${t.action_type}.`,
      };
    });
  }, [capabilities, services, discovered]);

  // Guard the launch button against a selection that can't produce anything.
  const runnablePairs = useMemo(() => {
    const svcScope = services.length ? services : discovered;
    const actScope = actions.length
      ? (actions as ActionType[])
      : EXPERIMENT_LIBRARY.map((t) => t.action_type);
    return actScope.reduce(
      (n, a) => n + (capabilities[a] ?? []).filter((s) => svcScope.includes(s)).length,
      0,
    );
  }, [services, actions, discovered, capabilities]);

  async function run() {
    if (!currentOrg || !session || running) return;
    // The checkbox selection IS a playbook — the same shape a YAML playbook
    // uses, so the agent has one code path for both.
    await launch({
      orgId: currentOrg.id,
      userId: session.user.id,
      playbook: selectionPlaybook({
        services,
        actions: actions as ActionType[],
      }),
    });
  }

  if (!canRun) return null;

  return (
    <div className="rounded-lg border border-[--color-border] p-4">
      <div className="flex flex-wrap items-end gap-3">
        <MultiSelect
          label="Attack services"
          emptyMeans="All discovered"
          options={serviceOptions}
          selected={services}
          onChange={setServices}
          disabled={running}
        />
        <MultiSelect
          label="Experiments"
          emptyMeans="All types"
          options={actionOptions}
          selected={actions}
          onChange={setActions}
          disabled={running}
        />

        <button
          onClick={run}
          disabled={running || runnablePairs === 0}
          className="inline-flex items-center gap-2 rounded-md bg-[--color-accent] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:opacity-90 disabled:opacity-60"
        >
          {running ? (
            <>
              <Spinner />
              {stage ? `${stage}…` : "Starting…"}
              {progress && ` (${progress.index}/${progress.total})`}
            </>
          ) : (
            "Run one-click audit"
          )}
        </button>
      </div>

      {!running && (
        <p className="mt-3 text-xs text-[--color-muted]">
          {runnablePairs === 0 ? (
            <span className="text-[--color-danger]">
              That combination has no runnable experiment — widen the selection.
            </span>
          ) : (
            <>
              {runnablePairs} runnable service/fault combination
              {runnablePairs === 1 ? "" : "s"}. The agent designs experiments
              within your selection, then runs them one at a time: inject →
              observe → audit → propose fixes.
            </>
          )}
        </p>
      )}

      {error && <p className="mt-2 text-xs text-[--color-danger]">{error}</p>}
      {running && !error && (
        <p className="mt-3 text-xs text-[--color-muted]">
          Jumping to the live timeline — the remaining experiments run in
          sequence after this one.
        </p>
      )}
    </div>
  );
}

function Spinner() {
  return (
    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
  );
}
