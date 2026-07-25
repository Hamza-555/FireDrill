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
import { useCapabilities, EMPTY_CAPS } from "@/lib/capabilities";
import { Button, Spinner } from "@/ui/primitives";
import { AgentChip, agentForStage, stageColor, stageLabel } from "@/ui/status";
import { MultiSelect, type MultiSelectOption } from "./MultiSelect";
import { useAuditRun } from "./useAuditRun";

/**
 * One-click Audit — THE primary CTA, rendered as a hero rather than a card.
 *
 * Pick which services to attack, which fault types to use (both default to
 * "everything eligible"), and how many experiments to run. The selection is
 * encoded as an ad-hoc Playbook on the audit_runs row; the agent picks it up
 * over Realtime, plans within that box, and runs each resulting experiment ONE
 * AT A TIME.
 *
 * We watch this run's row and jump to the first experiment's live timeline as
 * soon as the plan publishes it — the rest of the batch streams into the same
 * run, with stage progress shown here. Role-gated to admin/operator (RLS
 * enforces it server-side too); a run injects real chaos.
 */

const COUNT_CHOICES = [1, 2, 3, 4, 6];

/**
 * Rough wall-clock estimate, from the actual pipeline shape: ~45s of recon +
 * plan up front, then per experiment a 60s fault window plus ~45s of observe
 * polling, audit, and remediation, plus the 30s cooldown between runs.
 * Deliberately approximate — it's there to set expectations before someone
 * launches chaos, not to be a countdown.
 */
function estimateMinutes(n: number): number {
  const seconds = 45 + n * 105 + Math.max(0, n - 1) * 30;
  return Math.max(1, Math.round(seconds / 60));
}

export function RunAuditButton() {
  const { session } = useAuth();
  const { currentOrg } = useOrg();
  const [services, setServices] = useState<string[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [maxExperiments, setMaxExperiments] = useState(2);
  const { running, stage, progress, error, launch } = useAuditRun();

  const canRun = currentOrg?.role === "admin" || currentOrg?.role === "operator";

  // Live capability, snapshotted by the agent — so the choices here are exactly
  // what the runner will accept, not a guess from the service list.
  const { data: capState } = useCapabilities(currentOrg?.id);
  const caps = capState?.caps ?? EMPTY_CAPS;

  // The Experiment Library intersected with what's actually breakable right
  // now. Harness containers (flagd, load-generator…) never appear: the runner
  // excludes them at the source.
  const capabilities = useMemo(() => capabilityMap(caps), [caps]);
  const discovered = caps.containers;

  const serviceOptions: MultiSelectOption[] = useMemo(() => {
    // A service is attackable if ANY catalogued fault can run against it.
    const attackable = new Set(Object.values(capabilities).flat());
    return discovered.map((name: string) => ({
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
      const targets = (capabilities[t.action_type] ?? []).filter((s: string) =>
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
      (n, a) => n + (capabilities[a] ?? []).filter((s: string) => svcScope.includes(s)).length,
      0,
    );
  }, [services, actions, discovered, capabilities]);

  // How many services are actually in the blast radius, for the hero line.
  const servicesInScope = useMemo(() => {
    const attackable = new Set(Object.values(capabilities).flat());
    const scope = services.length ? services : discovered;
    return scope.filter((s: string) => attackable.has(s)).length;
  }, [services, discovered, capabilities]);

  const planned = Math.min(maxExperiments, runnablePairs);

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
        maxExperiments,
      }),
    });
  }

  if (!canRun) return null;

  return (
    <section className="relative overflow-hidden rounded-2xl border border-accent/20 bg-surface/60 p-6 shadow-[0_0_80px_-30px_var(--color-accent)] backdrop-blur-sm">
      {/* Ambient wash — makes the hero read as elevated without a heavy border. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-70"
        style={{
          background:
            "radial-gradient(38rem 18rem at 12% -4rem, color-mix(in oklch, var(--color-accent) 20%, transparent), transparent 70%)",
        }}
      />

      <div className="relative">
        {running ? (
          <RunProgress stage={stage} progress={progress} />
        ) : (
          <>
            <div className="flex flex-wrap items-start gap-6">
              <div className="min-w-[16rem] flex-1">
                <div className="text-[0.7rem] font-medium uppercase tracking-[0.14em] text-accent-hi">
                  Autonomous audit
                </div>
                <h2 className="mt-2 text-2xl font-semibold tracking-[-0.02em]">
                  Attack it before production does
                </h2>
                <p className="mt-2 max-w-lg text-sm leading-relaxed text-muted">
                  The agent designs experiments inside your selection, injects
                  each fault one at a time, and audits whether your monitoring
                  actually noticed.
                </p>
              </div>

              <div className="flex flex-col items-stretch gap-2 sm:items-end">
                <Button
                  onClick={run}
                  variant="primary"
                  size="lg"
                  disabled={runnablePairs === 0}
                  className="w-full sm:w-auto"
                >
                  Run AI audit
                  <span aria-hidden className="opacity-80">
                    →
                  </span>
                </Button>
                {runnablePairs > 0 && (
                  <span className="text-center text-xs text-faint sm:text-right">
                    ≈ {estimateMinutes(planned)} min · injects real faults
                  </span>
                )}
              </div>
            </div>

            {/* Blast radius, stated as a sentence before any controls — you
                should know what you're about to do without decoding widgets. */}
            <p className="mt-5 text-sm text-muted">
              {runnablePairs === 0 ? (
                <span className="text-danger">
                  That combination has no runnable experiment — widen the
                  selection.
                </span>
              ) : (
                <>
                  Up to{" "}
                  <strong className="font-semibold text-fg">
                    {planned} experiment{planned === 1 ? "" : "s"}
                  </strong>{" "}
                  across{" "}
                  <strong className="font-semibold text-fg">
                    {servicesInScope} service{servicesInScope === 1 ? "" : "s"}
                  </strong>
                  , chosen from {runnablePairs} runnable service/fault
                  combination{runnablePairs === 1 ? "" : "s"}.
                </>
              )}
            </p>

            <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-border pt-4">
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
              <CountPicker value={maxExperiments} onChange={setMaxExperiments} />
            </div>
          </>
        )}

        {error && (
          <p className="mt-3 text-sm text-danger">{error}</p>
        )}
      </div>
    </section>
  );
}

/** How many experiments the plan may produce — the playbook's max_experiments. */
function CountPicker({
  value,
  onChange,
}: {
  value: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="px-0.5 text-[0.65rem] uppercase tracking-wide text-muted">
        Experiments
      </span>
      <div className="inline-flex overflow-hidden rounded-lg border border-border bg-elevated">
        {COUNT_CHOICES.map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onChange(n)}
            aria-pressed={value === n}
            className={`px-3 py-2 text-sm tabular-nums transition ${
              value === n
                ? "bg-accent/20 font-semibold text-accent-hi"
                : "text-muted hover:bg-surface hover:text-fg"
            }`}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Live stage readout. A run takes minutes, so a spinner alone reads as "hung" —
 * naming the current stage in the stage's own color makes the wait legible, and
 * naming the agent that owns it makes the run read as a relay between five
 * specialists, which is what it actually is.
 */
function RunProgress({
  stage,
  progress,
}: {
  stage: string | null;
  progress: { index: number; total: number } | null;
}) {
  const color = stageColor(stage);
  const agent = agentForStage(stage);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <Spinner className="text-accent-hi" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {agent && <AgentChip agent={agent} live />}
            <span
              className="text-lg font-semibold tracking-tight"
              style={{ color }}
            >
              {stageLabel(stage)}
            </span>
            {progress && (
              <span className="text-sm tabular-nums text-muted">
                experiment {progress.index} of {progress.total}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-muted">
            Jumping to the live timeline — the remaining experiments run in
            sequence after this one.
          </p>
        </div>
      </div>
      <div className="mt-4 h-0.5 w-full overflow-hidden rounded-full bg-elevated">
        <div className="fd-sweep h-full w-full" />
      </div>
    </div>
  );
}
