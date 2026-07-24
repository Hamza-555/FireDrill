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
        <span
          className={`rounded-full border px-2 py-0.5 text-[0.65rem] font-medium uppercase tracking-wide ${
            view.mode === "ai"
              ? "border-accent/30 bg-accent/10 text-accent-hi"
              : "border-border bg-elevated text-muted"
          }`}
        >
          {view.mode === "ai" ? "AI-planned" : "explicit"}
        </span>
        <span className="ml-auto text-xs text-faint">
          nothing is injected
        </span>
      </div>

      {view.blocked && (
        <p className="rounded-lg border border-danger/30 bg-danger/8 p-3 text-xs leading-relaxed text-danger">
          {view.blocked}
        </p>
      )}

      <div className="text-xs text-faint">
        Targets ({view.targets.length}):{" "}
        <span className="text-muted">
          {view.targets.join(", ") || "—"}
        </span>
      </div>

      {view.mode === "explicit" && view.expansion && (
        <>
          <ol className="space-y-2">
            {view.expansion.experiments.map((e, i) => (
              <li
                key={`${e.service_name}-${e.action_type}-${i}`}
                className="rounded-lg border border-border bg-elevated/50 p-3 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-elevated text-[0.6rem] tabular-nums text-faint"
                  >
                    {i + 1}
                  </span>
                  <span className="font-medium">{e.service_name}</span>
                  <code className="rounded bg-ember/12 px-1.5 py-0.5 font-mono text-ember">
                    {e.action_type}
                  </code>
                </div>
                <div className="mt-1.5 font-mono text-[0.7rem] text-faint">
                  {JSON.stringify(e.params)}
                </div>
                <div className="mt-1.5 text-muted">
                  {e.expected_detection.should_alert ? (
                    <>
                      expect{" "}
                      <span className="font-medium text-accent-hi">
                        {e.expected_detection.expected_alert_name ?? "any alert"}
                      </span>{" "}
                      within {e.expected_detection.max_time_to_detect_s}s
                    </>
                  ) : (
                    <span className="text-faint">
                      no alert expected (accepted blind spot)
                    </span>
                  )}
                  <span className="text-faint">
                    {" "}
                    via {e.expected_detection.expected_signals.join("/")}
                  </span>
                </div>
              </li>
            ))}
          </ol>

          {view.expansion.experiments.length === 0 && (
            <p className="rounded-lg border border-dashed border-border-strong p-3 text-xs text-faint">
              No experiments yet — add a step with at least one runnable target.
            </p>
          )}

          {/* The guardrail as a bar: "how close am I to the ceiling" is a
              proportion question, and a number alone doesn't answer it. */}
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between text-xs">
              <span className="text-faint">Total injected fault</span>
              <span
                className={`tabular-nums ${
                  total > guardrail
                    ? "font-medium text-danger"
                    : "text-muted"
                }`}
              >
                {total}s / {guardrail}s
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-elevated">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{
                  width: `${Math.min(100, (total / Math.max(1, guardrail)) * 100)}%`,
                  background:
                    total > guardrail
                      ? "var(--color-danger)"
                      : "var(--color-ember)",
                }}
              />
            </div>
            {view.expansion.experiments.length > 0 && (
              <p className="text-xs text-faint">
                {view.expansion.experiments.length} experiment
                {view.expansion.experiments.length === 1 ? "" : "s"}, run one at
                a time.
              </p>
            )}
          </div>
        </>
      )}

      {view.mode === "ai" && (
        <div className="space-y-2 text-xs">
          <p className="text-faint">The planner may choose from:</p>
          {Object.entries(view.runnable).map(([action, list]) => (
            <div key={action} className="flex flex-wrap items-baseline gap-1.5">
              <code className="rounded bg-ember/12 px-1.5 py-0.5 font-mono text-ember">
                {action}
              </code>
              <span className="text-muted">{list.join(", ")}</span>
            </div>
          ))}
          <p className="pt-1 text-faint">
            Max {playbook.spec.plan.max_experiments} experiment
            {playbook.spec.plan.max_experiments === 1 ? "" : "s"}.
          </p>
        </div>
      )}

      {view.expansion?.warnings.length ? (
        <div className="space-y-1 rounded-lg border border-warn/30 bg-warn/8 p-3">
          <p className="text-xs font-medium text-warn">
            {view.expansion.warnings.length} warning
            {view.expansion.warnings.length === 1 ? "" : "s"}
          </p>
          {view.expansion.warnings.map((w) => (
            <p key={w} className="text-xs leading-relaxed text-warn/90">
              {w}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
