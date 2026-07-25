import {
  EXPERIMENT_LIBRARY,
  templateFor,
  type ActionType,
  type PlaybookStep,
} from "@firedrill/shared";
import { MultiSelect, type MultiSelectOption } from "@/features/audit/MultiSelect";
import { Field, NumberInput, Select, TextArea, TextInput, Toggle } from "./fields";

const SIGNALS = ["traces", "logs", "metrics"] as const;

/**
 * One experiment, in form shape.
 *
 * The layout follows the story the playbook tells: WHAT we break (action +
 * services + parameters), then WHAT SHOULD NOTICE (the expectation). The second
 * half is visually the heavier one on purpose, it is the part that turns
 * "we broke something" into a testable claim about your monitoring.
 */
export function StepEditor({
  step,
  index,
  capabilities,
  onChange,
  onRemove,
  onMove,
  canMoveUp,
  canMoveDown,
}: {
  step: PlaybookStep;
  index: number;
  capabilities: Partial<Record<ActionType, string[]>>;
  onChange: (patch: Partial<PlaybookStep>) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const template = templateFor(step.action);
  const runnable = capabilities[step.action] ?? [];

  const serviceOptions: MultiSelectOption[] = runnable.map((s) => ({
    value: s,
    label: s,
  }));

  // A step whose action has no live target can still be edited, it just can't
  // run. Say so here rather than letting the preview be the first hint.
  const noTargets = runnable.length === 0;
  const selected = step.services ?? [];
  const unrunnable = selected.filter((s) => !runnable.includes(s));

  function patchParams(patch: Record<string, number | undefined>) {
    onChange({ params: { ...step.params, ...patch } });
  }
  function patchExpect(patch: Partial<PlaybookStep["expect"]>) {
    onChange({ expect: { ...step.expect, ...patch } });
  }

  return (
    <div
      className={`rounded-xl border bg-bg/40 p-4 transition ${
        step.skip
          ? "border-dashed border-border opacity-55"
          : "border-border hover:border-border-strong"
      }`}
    >
      <div className="mb-4 flex items-center gap-2">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-elevated font-mono text-[0.65rem] tabular-nums text-muted">
          {index + 1}
        </span>
        <input
          type="text"
          value={step.name ?? ""}
          placeholder="step-name"
          onChange={(e) => onChange({ name: e.target.value })}
          className="flex-1 border-0 border-b border-transparent bg-transparent px-0 py-0.5 text-sm font-medium outline-none transition placeholder:text-faint focus:border-accent"
        />
        <button
          type="button"
          onClick={() => onMove(-1)}
          disabled={!canMoveUp}
          title="Move up"
          className="rounded-md px-1.5 py-0.5 text-xs text-faint transition hover:bg-elevated hover:text-fg disabled:opacity-25"
        >
          ↑
        </button>
        <button
          type="button"
          onClick={() => onMove(1)}
          disabled={!canMoveDown}
          title="Move down"
          className="rounded-md px-1.5 py-0.5 text-xs text-faint transition hover:bg-elevated hover:text-fg disabled:opacity-25"
        >
          ↓
        </button>
        <button
          type="button"
          onClick={onRemove}
          title="Remove step"
          className="rounded-md px-1.5 py-0.5 text-xs text-faint transition hover:bg-danger/10 hover:text-danger"
        >
          ✕
        </button>
      </div>

      {/* ── What we break ─────────────────────────────────── */}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Fault" hint={template?.mechanism}>
          <Select<ActionType>
            value={step.action}
            onChange={(action) => {
              // Services are action-specific; keep only ones the new action can
              // actually run against instead of carrying a dead selection.
              const nextRunnable = capabilities[action] ?? [];
              onChange({
                action,
                services: (step.services ?? []).filter((s) =>
                  nextRunnable.includes(s),
                ),
              });
            }}
            options={EXPERIMENT_LIBRARY.map((t) => ({
              value: t.action_type,
              label: `${t.title} (${t.action_type})`,
            }))}
          />
        </Field>

        <Field
          label="Target services"
          hint={
            noTargets
              ? "No discovered service supports this fault."
              : `${runnable.length} runnable`
          }
        >
          <MultiSelect
            label="Services"
            emptyMeans="Playbook targets"
            options={serviceOptions}
            selected={selected}
            onChange={(services) =>
              onChange({ services: services.length ? services : undefined })
            }
            disabled={noTargets}
          />
        </Field>

        <Field label="Duration">
          <NumberInput
            value={step.params.duration_s ?? template?.default_params.duration_s ?? 60}
            min={5}
            max={300}
            onChange={(duration_s) => patchParams({ duration_s })}
            suffix="seconds (5-300)"
          />
        </Field>

        {step.action === "latency" && (
          <Field label="Added latency">
            <NumberInput
              value={step.params.latency_ms ?? 3000}
              min={10}
              max={10000}
              step={100}
              onChange={(latency_ms) => patchParams({ latency_ms })}
              suffix="ms"
            />
          </Field>
        )}
        {step.action === "errors" && (
          <Field label="Error rate" hint="Fraction of responses forced to fail.">
            <NumberInput
              value={step.params.error_rate ?? 0.5}
              min={0}
              max={1}
              step={0.05}
              onChange={(error_rate) => patchParams({ error_rate })}
              suffix="0-1"
            />
          </Field>
        )}
        {step.action === "cpu-stress" && (
          <Field label="CPU throttle">
            <NumberInput
              value={step.params.cpu_load_pct ?? 90}
              min={10}
              max={100}
              onChange={(cpu_load_pct) => patchParams({ cpu_load_pct })}
              suffix="% load"
            />
          </Field>
        )}
        {step.action === "memory-pressure" && (
          <Field label="Memory ceiling">
            <NumberInput
              value={step.params.memory_limit_pct ?? 25}
              min={5}
              max={90}
              onChange={(memory_limit_pct) => patchParams({ memory_limit_pct })}
              suffix="% of limit"
            />
          </Field>
        )}
      </div>

      {/* pause and network-partition take no parameters beyond duration: the
          fault is binary. Saying so beats an empty row that reads as a bug. */}
      {(step.action === "pause" || step.action === "network-partition") && (
        <p className="mt-2 text-xs text-faint">
          No parameters beyond duration. The fault is all-or-nothing.
        </p>
      )}

      {unrunnable.length > 0 && (
        <p className="mt-2 text-xs text-danger">
          {unrunnable.join(", ")} cannot take {step.action}, so they will be dropped.
        </p>
      )}

      <Field label="Hypothesis" className="mt-3">
        <TextArea
          value={step.hypothesis ?? ""}
          rows={2}
          placeholder="One sentence: what should happen, and why it matters."
          onChange={(hypothesis) => onChange({ hypothesis: hypothesis || undefined })}
        />
      </Field>

      {/* ── What should notice ────────────────────────────── */}
      {/* This half is the point of the product: everything above describes
          breaking something, this states what your monitoring owes you. */}
      <div className="mt-4 rounded-xl border border-accent/25 bg-accent/[0.05] p-4">
        <p className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em] text-accent-hi">
          <span
            aria-hidden
            className="h-1.5 w-1.5 rounded-full bg-accent-hi"
            style={{ boxShadow: "0 0 8px var(--color-accent)" }}
          />
          What should notice
        </p>

        <Toggle
          checked={step.expect.should_alert}
          onChange={(should_alert) => patchExpect({ should_alert })}
          label="An alert should fire"
          hint={
            step.expect.should_alert
              ? "If it doesn't, FireDrill records an observability gap and proposes the missing alert."
              : "Documents an accepted blind spot, which is different from an unknown one."
          }
        />

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field
            label="Expected alert name"
            hint="The SigNoz rule you expect to fire. Blank = any alert counts."
          >
            <TextInput
              mono
              value={step.expect.alert_name ?? ""}
              placeholder="AdServiceHighLatency"
              disabled={!step.expect.should_alert}
              onChange={(v) => patchExpect({ alert_name: v.trim() || null })}
            />
          </Field>

          <Field label="Max time to detect" hint="Slower than this is a finding.">
            <NumberInput
              value={step.expect.max_time_to_detect_s}
              min={10}
              max={900}
              step={10}
              onChange={(max_time_to_detect_s) =>
                patchExpect({ max_time_to_detect_s })
              }
              suffix="seconds"
            />
          </Field>
        </div>

        <Field
          label="Signals that should reveal it"
          className="mt-3"
          hint={
            step.expect.signals
              ? undefined
              : `Defaults to the library's: ${template?.expected_signals.join(", ") ?? "traces"}`
          }
        >
          <MultiSelect
            label="Signals"
            emptyMeans="Library default"
            options={SIGNALS.map((s) => ({ value: s, label: s }))}
            selected={step.expect.signals ?? []}
            onChange={(signals) =>
              patchExpect({
                signals: signals.length ? (signals as typeof SIGNALS[number][]) : undefined,
              })
            }
          />
        </Field>
      </div>

      <div className="mt-3">
        <Toggle
          checked={step.skip}
          onChange={(skip) => onChange({ skip })}
          label="Skip this step"
          hint="Keeps it in the file, so it still reviews and diffs."
        />
      </div>
    </div>
  );
}
