import { useState } from "react";
import {
  EXPERIMENT_LIBRARY,
  resolveTargets,
  type Capabilities,
  type ExperimentTemplate,
} from "@firedrill/shared";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { useCapabilities, EMPTY_CAPS } from "@/lib/capabilities";
import { Card, Chip, Mono, Note } from "@/ui/primitives";


const SIGNAL_TONE: Record<string, string> = {
  traces: "border-info/30 text-info",
  logs: "border-accent/30 text-accent-hi",
  metrics: "border-ok/30 text-ok",
};

function Detail({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[0.65rem] font-medium uppercase tracking-[0.1em] text-faint">
        {term}
      </dt>
      <dd className="mt-1 text-sm leading-relaxed text-muted">
        {children}
      </dd>
    </div>
  );
}

function TemplateCard({
  template,
  caps,
}: {
  template: ExperimentTemplate;
  caps: Capabilities;
}) {
  const [open, setOpen] = useState(false);
  const targets = resolveTargets(template, caps);
  const runnable = targets.length > 0;

  return (
    // The whole card is the expander: a summary always visible, the full spec
    // (targets, signals, mechanism, alert, blast radius) only when you ask for
    // it. Fourteen faults × six fields each was a wall of text to scan.
    <Card padded={false} className={runnable ? "" : "opacity-70"}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-start gap-3 p-4 text-left"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">{template.title}</h3>
            <Mono>{template.action_type}</Mono>
          </div>
          <p
            className={`mt-1.5 text-sm leading-relaxed text-muted ${
              open ? "" : "line-clamp-1"
            }`}
          >
            {template.description}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Chip
            className={runnable ? "border-ok/30 text-ok" : "text-faint"}
          >
            {runnable ? `${targets.length} runnable` : "no live target"}
          </Chip>
          <span
            aria-hidden
            className={`text-muted transition-transform ${open ? "rotate-180" : ""}`}
          >
            ▾
          </span>
        </div>
      </button>

      {open && (
        <div className="fd-rise space-y-4 border-t border-border p-4 pt-4">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
            <Detail term="Runnable targets">
              {runnable ? (
                <span className="flex flex-wrap gap-1">
                  {targets.map((t) => (
                    <Chip key={t} className="text-fg">
                      {t}
                    </Chip>
                  ))}
                </span>
              ) : (
                <span className="text-faint">
                  {template.targets.kind === "any_container"
                    ? "any running container"
                    : template.targets.kind === "flagged"
                      ? "services with a demo failure flag"
                      : template.targets.services.join(", ")}{" "}
                  — none available here
                </span>
              )}
            </Detail>

            <Detail term="Expected signals">
              <span className="flex flex-wrap gap-1">
                {template.expected_signals.map((s) => (
                  <Chip key={s} className={SIGNAL_TONE[s] ?? ""}>
                    {s}
                  </Chip>
                ))}
              </span>
            </Detail>

            <Detail term="Mechanism">{template.mechanism}</Detail>
            <Detail term="A good alert would">{template.expected_alert}</Detail>
            <div className="sm:col-span-2">
              <Detail term="Success criteria">{template.success_criteria}</Detail>
            </div>
          </dl>

          <p className="border-t border-border pt-3 text-xs leading-relaxed text-faint">
            <span className="text-muted">Blast radius:</span>{" "}
            {template.blast_radius} ·{" "}
            <span className="text-muted">Safety:</span> {template.safety}
          </p>
        </div>
      )}
    </Card>
  );
}

export function LibraryPage() {
  const { currentOrg } = useOrg();
  const { data: state } = useCapabilities(currentOrg?.id);
  const caps = state?.caps ?? EMPTY_CAPS;

  const runnableCount = EXPERIMENT_LIBRARY.filter(
    (t) => resolveTargets(t, caps).length > 0,
  ).length;

  return (
    <Page
      title="Experiment Library"
      subtitle="The vetted menu of chaos experiments FireDrill can run. The planner selects from this catalog — it never invents a fault. Targets shown are intersected with the services recon actually discovered."
    >
      {caps.containers.length === 0 ? (
        <Note icon="◇">
          No live capability yet, so no fault has a target. Run recon — it asks
          the runner what the target system can actually take right now.
        </Note>
      ) : (
        <p className="text-sm text-muted">
          <strong className="font-semibold text-fg">
            {EXPERIMENT_LIBRARY.length}
          </strong>{" "}
          fault types ·{" "}
          <strong className="font-semibold text-ok">
            {runnableCount}
          </strong>{" "}
          runnable against{" "}
          <strong className="font-semibold text-fg">
            {caps.containers.length}
          </strong>{" "}
          targetable services.
        </p>
      )}

      <div className="space-y-3">
        {EXPERIMENT_LIBRARY.map((t) => (
          <TemplateCard key={t.id} template={t} caps={caps} />
        ))}
      </div>
    </Page>
  );
}
