import { useQuery } from "@tanstack/react-query";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { Markdown } from "@/features/public-report/markdown";

interface Evidence {
  alert_fired?: boolean;
  time_to_detect_s?: number | null;
  signoz_links?: string[];
  notes?: string;
  metric_values?: Record<string, number>;
}
interface FindingRow {
  id: string;
  kind: string;
  severity: string;
  title: string;
  explanation_md: string;
  evidence: Evidence | null;
  created_at: string;
  experiment_id: string;
  service_name: string;
}

const SEV_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

function useFindings(orgId: string | undefined) {
  return useQuery({
    queryKey: ["findings", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<FindingRow[]> => {
      const { data: exps, error: eErr } = await supabase
        .from("experiments")
        .select("id, service:services(name)")
        .eq("org_id", orgId!);
      if (eErr) throw eErr;
      const svcByExp = new Map<string, string>();
      for (const e of exps ?? []) {
        const svc = (e as any).service as { name: string } | null;
        svcByExp.set((e as any).id, svc?.name ?? "—");
      }
      const ids = [...svcByExp.keys()];
      if (!ids.length) return [];

      const { data, error } = await supabase
        .from("findings")
        .select("id, kind, severity, title, explanation_md, evidence, created_at, experiment_id")
        .in("experiment_id", ids)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? [])
        .map((f) => ({
          ...(f as any),
          service_name: svcByExp.get((f as any).experiment_id) ?? "—",
        }))
        .sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9));
    },
  });
}

export function FindingsPage() {
  const { currentOrg } = useOrg();
  const { data: findings = [], isLoading, error } = useFindings(currentOrg?.id);

  const blindSpots = findings.filter((f) => f.kind === "observability_gap");
  const resilienceGaps = findings.filter((f) => f.kind === "resilience_gap");

  return (
    <Page
      title="Findings"
      subtitle="Resilience gaps and observability blind spots, with evidence."
    >
      {isLoading && <Note>Loading findings…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}
      {!isLoading && !error && findings.length === 0 && (
        <Note>
          No findings yet. The audit stage (05-audit) turns each experiment's facts
          into findings.
        </Note>
      )}

      {findings.length > 0 && (
        <div className="space-y-8">
          <Section
            title="Observability blind spots"
            hint="Failures your monitoring didn't catch."
            findings={blindSpots}
            empty="None — every simulated failure was detected. 🎉"
          />
          <Section
            title="Resilience gaps"
            hint="Where the system itself buckled under the fault."
            findings={resilienceGaps}
            empty="None recorded."
          />
        </div>
      )}
    </Page>
  );
}

function Section({
  title,
  hint,
  findings,
  empty,
}: {
  title: string;
  hint: string;
  findings: FindingRow[];
  empty: string;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-baseline gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[--color-muted]">
          {title}
        </h2>
        <span className="text-xs text-[--color-muted]">· {findings.length}</span>
      </div>
      <p className="-mt-1 text-xs text-[--color-muted]">{hint}</p>
      {findings.length === 0 ? (
        <p className="text-sm text-[--color-muted]">{empty}</p>
      ) : (
        <div className="space-y-3">
          {findings.map((f) => (
            <FindingCard key={f.id} finding={f} />
          ))}
        </div>
      )}
    </section>
  );
}

function FindingCard({ finding }: { finding: FindingRow }) {
  const ev = finding.evidence ?? {};
  return (
    <div className="rounded-lg border border-[--color-border] p-4">
      <div className="flex items-center gap-2">
        <SeverityBadge severity={finding.severity} />
        <span className="font-medium">{finding.title}</span>
        <span className="ml-auto text-xs text-[--color-muted]">
          {finding.service_name}
        </span>
      </div>
      <div className="mt-2 text-sm text-[--color-muted]">
        <Markdown source={finding.explanation_md} />
      </div>
      <EvidenceRow ev={ev} />
    </div>
  );
}

function EvidenceRow({ ev }: { ev: Evidence }) {
  const chips: string[] = [];
  if (ev.alert_fired === true) chips.push("✅ alert fired");
  if (ev.alert_fired === false) chips.push("🚨 no alert fired");
  if (ev.time_to_detect_s != null) chips.push(`⏱ ${ev.time_to_detect_s}s to detect`);

  if (!chips.length && !ev.signoz_links?.length) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-[--color-muted]">
      {chips.map((c, i) => (
        <span key={i} className="rounded border border-[--color-border] px-1.5 py-0.5">
          {c}
        </span>
      ))}
      {(ev.signoz_links ?? []).map((href, i) => (
        <a
          key={`l${i}`}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="text-[--color-accent] hover:underline"
        >
          evidence in SigNoz ↗
        </a>
      ))}
    </div>
  );
}

const SEV_TONE: Record<string, string> = {
  critical: "border-red-500/50 text-red-500",
  high: "border-orange-500/50 text-orange-500",
  medium: "border-amber-500/50 text-amber-500",
  low: "border-slate-400/40 text-slate-400",
};

function SeverityBadge({ severity }: { severity: string }) {
  const tone = SEV_TONE[severity] ?? "border-[--color-border] text-[--color-muted]";
  return (
    <span className={`rounded border px-1.5 py-0.5 text-xs ${tone}`}>{severity}</span>
  );
}

function Note({ children, tone }: { children: React.ReactNode; tone?: "error" }) {
  const cls =
    tone === "error"
      ? "border-red-500/40 bg-red-500/5 text-red-500"
      : "border-dashed border-[--color-border] text-[--color-muted]";
  return <div className={`rounded-lg border p-8 text-sm ${cls}`}>{children}</div>;
}
