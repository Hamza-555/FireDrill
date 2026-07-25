import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { Button, Card, Chip, Note } from "@/ui/primitives";

interface ReportRow {
  id: string;
  share_slug: string;
  generated_at: string;
  audit_run_id: string | null;
}

function useReports(orgId: string | undefined) {
  return useQuery({
    queryKey: ["reports", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<ReportRow[]> => {
      const { data, error } = await supabase
        .from("reports")
        .select("id, share_slug, generated_at, audit_run_id")
        .eq("org_id", orgId!)
        .order("generated_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as ReportRow[];
    },
  });
}

export function ReportsPage() {
  const { currentOrg } = useOrg();
  const { data: reports = [], isLoading, error } = useReports(currentOrg?.id);

  return (
    <Page
      title="Reports"
      subtitle="Shareable resilience reports. Anyone with the link can read one, with no account and no login."
    >
      {isLoading && <Note>Loading reports…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}
      {!isLoading && !error && reports.length === 0 && (
        <Note icon="▤">
          No reports yet. One is generated at the end of every audit run, or on
          demand with{" "}
          <code className="font-mono text-xs">
            pnpm --filter @firedrill/agent report
          </code>
          .
        </Note>
      )}

      <div className="space-y-3">
        {reports.map((r) => (
          <ReportCard key={r.id} report={r} />
        ))}
      </div>
    </Page>
  );
}

function ReportCard({ report }: { report: ReportRow }) {
  const [copied, setCopied] = useState(false);
  const path = `/r/${report.share_slug}`;
  const fullUrl = `${window.location.origin}${path}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked, the open link still works */
    }
  };

  const when = new Date(report.generated_at);

  return (
    <Card interactive>
      <div className="flex flex-wrap items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">
              {when.toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </span>
            <span className="text-sm text-faint">
              {when.toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })}
            </span>
            {/* A run-scoped report describes one audit; an untagged one is the
                all-time view. Worth saying which, since they read alike. */}
            <Chip
              className={
                report.audit_run_id
                  ? "border-accent/30 text-accent-hi"
                  : ""
              }
            >
              {report.audit_run_id ? "single run" : "all-time"}
            </Chip>
          </div>
          <a
            href={path}
            target="_blank"
            rel="noreferrer noopener"
            className="mt-1 inline-block font-mono text-xs text-faint transition hover:text-accent-hi"
          >
            {path}
          </a>
        </div>

        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="ghost" onClick={copy}>
            {copied ? "Copied ✓" : "Copy link"}
          </Button>
          <a href={path} target="_blank" rel="noreferrer noopener">
            <Button size="sm" variant="secondary">
              Open ↗
            </Button>
          </a>
        </div>
      </div>
    </Card>
  );
}
