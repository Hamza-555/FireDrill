import { useQuery } from "@tanstack/react-query";
import {
  EXPERIMENT_LIBRARY,
  resolveTargets,
  type ExperimentTemplate,
} from "@firedrill/shared";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";

// The discovered service names for this org, used to show which library faults
// are actually runnable against the live system right now.
function useDiscoveredServices(orgId: string | undefined) {
  return useQuery({
    queryKey: ["service-names", orgId],
    enabled: !!orgId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("services")
        .select("signoz_service_name")
        .eq("org_id", orgId!);
      if (error) throw error;
      return (data ?? []).map((r) => r.signoz_service_name as string);
    },
  });
}

const SIGNAL_TONE: Record<string, string> = {
  traces: "border-sky-500/40 text-sky-500",
  logs: "border-violet-500/40 text-violet-500",
  metrics: "border-emerald-500/40 text-emerald-500",
};

function Chip({ children, tone }: { children: string; tone: string }) {
  return (
    <span className={`rounded border px-1.5 py-0.5 text-xs ${tone}`}>
      {children}
    </span>
  );
}

function TemplateCard({
  template,
  discovered,
}: {
  template: ExperimentTemplate;
  discovered: string[];
}) {
  const targets = resolveTargets(template, discovered);
  const runnable = targets.length > 0;

  return (
    <div className="space-y-3 rounded-lg border border-[--color-border] p-4">
      <div className="flex items-start gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="font-medium">{template.title}</h3>
            <span className="rounded bg-[--color-surface] px-1.5 py-0.5 font-mono text-xs text-[--color-muted]">
              {template.action_type}
            </span>
          </div>
          <p className="mt-1 text-sm text-[--color-muted]">
            {template.description}
          </p>
        </div>
        <span
          className={`ml-auto shrink-0 rounded border px-2 py-0.5 text-xs ${
            runnable
              ? "border-green-500/40 text-green-500"
              : "border-[--color-border] text-[--color-muted]"
          }`}
        >
          {runnable ? `${targets.length} runnable` : "no live target"}
        </span>
      </div>

      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs uppercase tracking-wide text-[--color-muted]">
            Runnable targets
          </dt>
          <dd className="mt-0.5">
            {runnable ? (
              <span className="flex flex-wrap gap-1">
                {targets.map((t) => (
                  <Chip key={t} tone="border-[--color-border] text-[--color-fg]">
                    {t}
                  </Chip>
                ))}
              </span>
            ) : (
              <span className="text-[--color-muted]">
                {template.supported_services === "*"
                  ? "any discovered service"
                  : template.supported_services.join(", ")}{" "}
                — none deployed here
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-[--color-muted]">
            Expected signals
          </dt>
          <dd className="mt-0.5 flex flex-wrap gap-1">
            {template.expected_signals.map((s) => (
              <Chip key={s} tone={SIGNAL_TONE[s] ?? ""}>
                {s}
              </Chip>
            ))}
          </dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-[--color-muted]">
            Mechanism
          </dt>
          <dd className="mt-0.5 text-[--color-muted]">{template.mechanism}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-[--color-muted]">
            Good alert
          </dt>
          <dd className="mt-0.5 text-[--color-muted]">
            {template.expected_alert}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs uppercase tracking-wide text-[--color-muted]">
            Success criteria
          </dt>
          <dd className="mt-0.5 text-[--color-muted]">
            {template.success_criteria}
          </dd>
        </div>
      </dl>

      <p className="border-t border-[--color-border] pt-2 text-xs text-[--color-muted]">
        <span className="text-[--color-fg]">Blast radius:</span>{" "}
        {template.blast_radius} · <span className="text-[--color-fg]">Safety:</span>{" "}
        {template.safety}
      </p>
    </div>
  );
}

export function LibraryPage() {
  const { currentOrg } = useOrg();
  const { data: discovered = [] } = useDiscoveredServices(currentOrg?.id);

  const runnableCount = EXPERIMENT_LIBRARY.filter(
    (t) => resolveTargets(t, discovered).length > 0,
  ).length;

  return (
    <Page
      title="Experiment Library"
      subtitle="The vetted menu of chaos experiments FireDrill can run. The planner selects from this catalog — it does not invent faults. Targets shown are intersected with the services recon actually discovered."
    >
      <div className="text-xs text-[--color-muted]">
        {EXPERIMENT_LIBRARY.length} fault types · {runnableCount} runnable
        against {discovered.length} discovered services.
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {EXPERIMENT_LIBRARY.map((t) => (
          <TemplateCard key={t.id} template={t} discovered={discovered} />
        ))}
      </div>
    </Page>
  );
}
