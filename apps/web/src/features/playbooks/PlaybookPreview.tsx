import { useMemo } from "react";
import {
  expandPlaybook,
  checkGuardrails,
  resolveTargetServices,
  capabilityMap,
  isExplicit,
  type Playbook,
} from "@firedrill/shared";

/**
 * Inline dry run.
 *
 * This calls the SAME pure functions the CLI's `playbook <file>` preview and
 * the agent's plan stage call — expandPlaybook / checkGuardrails — so what you
 * see here is what will actually run, not a UI approximation of it. That is the
 * reason those functions are pure and live in packages/shared.
 */
export function PlaybookPreview({
  playbook,
  discovered,
}: {
  playbook: Playbook;
  discovered: string[];
}) {
  const view = useMemo(() => {
    const targets = resolveTargetServices(playbook.spec.targets, discovered);
    if (isExplicit(playbook)) {
      const expansion = expandPlaybook(playbook, discovered);
      return {
        mode: "explicit" as const,
        targets,
        expansion,
        blocked: checkGuardrails(playbook, expansion),
        runnable: {} as Record<string, string[]>,
      };
    }
    const full = capabilityMap(discovered);
    const allowed = playbook.spec.plan.actions;
    const runnable: Record<string, string[]> = {};
    for (const [action, list] of Object.entries(full)) {
      if (allowed.length && !allowed.includes(action as never)) continue;
      const inScope = list.filter((s) => targets.includes(s));
      if (inScope.length) runnable[action] = inScope;
    }
    return {
      mode: "ai" as const,
      targets,
      expansion: null,
      runnable,
      blocked: Object.keys(runnable).length
        ? null
        : "No runnable (service, fault) combination — the planner would have nothing to choose from.",
    };
  }, [playbook, discovered]);

  const guardrail = playbook.spec.guardrails.max_total_fault_s;
  const total = view.expansion?.totalFaultSeconds ?? 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold">Dry run</h2>
        <span className="rounded bg-[--color-surface] px-1.5 py-0.5 font-mono text-[0.65rem] uppercase text-[--color-muted]">
          {view.mode}
        </span>
      </div>

      {view.blocked && (
        <p className="rounded-md border border-[--color-danger]/40 bg-[--color-danger]/5 p-2.5 text-xs text-[--color-danger]">
          {view.blocked}
        </p>
      )}

      <div className="text-xs text-[--color-muted]">
        Targets ({view.targets.length}):{" "}
        <span className="text-[--color-fg]">
          {view.targets.join(", ") || "—"}
        </span>
      </div>

      {view.mode === "explicit" && view.expansion && (
        <>
          <ol className="space-y-2">
            {view.expansion.experiments.map((e, i) => (
              <li
                key={`${e.service_name}-${e.action_type}-${i}`}
                className="rounded-md border border-[--color-border] p-2.5 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium">{e.service_name}</span>
                  <code className="rounded bg-[--color-surface] px-1 py-0.5">
                    {e.action_type}
                  </code>
                </div>
                <div className="mt-1 font-mono text-[0.7rem] text-[--color-muted]">
                  {JSON.stringify(e.params)}
                </div>
                <div className="mt-1">
                  {e.expected_detection.should_alert ? (
                    <>
                      expect{" "}
                      <span className="text-[--color-accent]">
                        {e.expected_detection.expected_alert_name ?? "any alert"}
                      </span>{" "}
                      within {e.expected_detection.max_time_to_detect_s}s
                    </>
                  ) : (
                    <span className="text-[--color-muted]">
                      no alert expected (accepted blind spot)
                    </span>
                  )}
                  <span className="text-[--color-muted]">
                    {" "}
                    via {e.expected_detection.expected_signals.join("/")}
                  </span>
                </div>
              </li>
            ))}
          </ol>

          {view.expansion.experiments.length === 0 && (
            <p className="rounded-md border border-dashed border-[--color-border] p-3 text-xs text-[--color-muted]">
              No experiments yet — add a step with at least one runnable target.
            </p>
          )}

          <p
            className={`text-xs ${
              total > guardrail ? "text-[--color-danger]" : "text-[--color-muted]"
            }`}
          >
            Total injected fault: {total}s (guardrail {guardrail}s)
            {view.expansion.experiments.length > 0 && (
              <> · {view.expansion.experiments.length} experiment(s), run one at a time</>
            )}
          </p>
        </>
      )}

      {view.mode === "ai" && (
        <div className="space-y-1.5 text-xs">
          <p className="text-[--color-muted]">The planner may choose from:</p>
          {Object.entries(view.runnable).map(([action, list]) => (
            <div key={action}>
              <code className="rounded bg-[--color-surface] px-1 py-0.5">
                {action}
              </code>{" "}
              <span className="text-[--color-muted]">{list.join(", ")}</span>
            </div>
          ))}
          <p className="pt-1 text-[--color-muted]">
            Max {playbook.spec.plan.max_experiments} experiment(s).
          </p>
        </div>
      )}

      {view.expansion?.warnings.length ? (
        <div className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/5 p-2.5">
          <p className="text-xs font-medium text-amber-500">Warnings</p>
          {view.expansion.warnings.map((w) => (
            <p key={w} className="text-xs text-amber-500/90">
              {w}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
