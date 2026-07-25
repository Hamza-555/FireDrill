import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { Card, Chip, Note, SectionHeading } from "@/ui/primitives";
import { SeverityPill } from "@/ui/status";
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
        svcByExp.set((e as any).id, svc?.name ?? "-");
      }
      const ids = [...svcByExp.keys()];
      if (!ids.length) return [];

      const { data, error } = await supabase
        .from("findings")
        .select("id, kind, severity, title, explanation_md, evidence, created_at, experiment_id, service_name")
        .in("experiment_id", ids)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? [])
        .map((f) => ({
          ...(f as any),
          // The service the finding is ABOUT, which is not always the one
          // attacked. Falls back to the target for rows written before the
          // column existed, matching how scoring resolves it.
          service_name:
            (f as any).service_name ??
            svcByExp.get((f as any).experiment_id) ??
            "-",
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
      subtitle="What broke, and what your monitoring failed to say about it."
    >
      {isLoading && <Note>Loading findings…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}
      {!isLoading && !error && findings.length === 0 && (
        <Note icon="◭">
          No findings yet. The audit stage turns each experiment's observed
          facts into findings.
        </Note>
      )}

      {findings.length > 0 && (
        <div className="space-y-10">
          <Group
            title="Observability blind spots"
            hint="Failures your monitoring did not catch. Each one is an alert you do not have."
            findings={blindSpots}
            empty="None. Every simulated failure was detected."
          />
          <Group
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

function Group({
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
    <section className="space-y-4">
      <SectionHeading title={title} hint={hint} count={findings.length} />
      {findings.length === 0 ? (
        <Note tone="ok" icon="✓">
          {empty}
        </Note>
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
    <Card>
      <div className="flex flex-wrap items-center gap-2.5">
        <SeverityPill severity={finding.severity} size="sm" />
        <h3 className="min-w-0 font-medium">{finding.title}</h3>
        <Link
          to="/experiments/$experimentId"
          params={{ experimentId: finding.experiment_id }}
          className="ml-auto shrink-0 text-xs text-faint transition hover:text-accent-hi"
        >
          {finding.service_name} ↗
        </Link>
      </div>

      <div className="mt-3 text-sm leading-relaxed text-muted">
        <Markdown source={finding.explanation_md} />
      </div>

      <EvidenceRow ev={ev} />
    </Card>
  );
}

function EvidenceRow({ ev }: { ev: Evidence }) {
  const chips: { text: string; tone?: "ok" | "danger" }[] = [];
  if (ev.alert_fired === true) chips.push({ text: "alert fired", tone: "ok" });
  if (ev.alert_fired === false)
    chips.push({ text: "no alert fired", tone: "danger" });
  if (ev.time_to_detect_s != null)
    chips.push({ text: `${ev.time_to_detect_s}s to detect` });

  if (!chips.length && !ev.signoz_links?.length) return null;

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3">
      {chips.map((c, i) => (
        <Chip
          key={i}
          className={
            c.tone === "ok"
              ? "border-ok/30 text-ok"
              : c.tone === "danger"
                ? "border-danger/30 text-danger"
                : ""
          }
        >
          {c.text}
        </Chip>
      ))}
      {(ev.signoz_links ?? []).map((href, i) => (
        <a
          key={`l${i}`}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="text-xs text-accent-hi transition hover:underline"
        >
          evidence in SigNoz ↗
        </a>
      ))}
    </div>
  );
}
