import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Page } from "@/app/page";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";

interface ReportRow {
  id: string;
  share_slug: string;
  generated_at: string;
}

function useReports(orgId: string | undefined) {
  return useQuery({
    queryKey: ["reports", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<ReportRow[]> => {
      const { data, error } = await supabase
        .from("reports")
        .select("id, share_slug, generated_at")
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
      subtitle="Shareable resilience reports. Anyone with a link can read it — no account needed."
    >
      {isLoading && <Note>Loading reports…</Note>}
      {error && <Note tone="error">Failed to load: {(error as Error).message}</Note>}
      {!isLoading && !error && reports.length === 0 && (
        <Note>
          No reports yet. The agent generates one from the latest experiments and
          findings (<code className="text-xs">pnpm --filter @firedrill/agent report</code>).
        </Note>
      )}

      {reports.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-[--color-border]">
          <table className="w-full text-sm">
            <thead className="border-b border-[--color-border] text-left text-[--color-muted]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Generated</th>
                <th className="px-4 py-2.5 font-medium">Public link</th>
                <th className="px-4 py-2.5 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <ReportRowItem key={r.id} report={r} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

function ReportRowItem({ report }: { report: ReportRow }) {
  const [copied, setCopied] = useState(false);
  const path = `/r/${report.share_slug}`;
  const fullUrl = `${window.location.origin}${path}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked — the open link still works */
    }
  };

  return (
    <tr className="border-b border-[--color-border] last:border-0 hover:bg-[--color-surface]">
      <td className="whitespace-nowrap px-4 py-2.5 text-[--color-muted]">
        {new Date(report.generated_at).toLocaleString()}
      </td>
      <td className="px-4 py-2.5">
        <a
          href={path}
          target="_blank"
          rel="noreferrer noopener"
          className="text-[--color-accent] hover:underline"
        >
          {path}
        </a>
      </td>
      <td className="px-4 py-2.5 text-right">
        <button
          onClick={copy}
          className="rounded-md border border-[--color-border] px-2 py-1 text-xs text-[--color-muted] hover:text-[--color-fg]"
        >
          {copied ? "Copied!" : "Copy link"}
        </button>
      </td>
    </tr>
  );
}

function Note({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone?: "error";
}) {
  const cls =
    tone === "error"
      ? "border-red-500/40 bg-red-500/5 text-red-500"
      : "border-dashed border-[--color-border] text-[--color-muted]";
  return <div className={`rounded-lg border p-8 text-sm ${cls}`}>{children}</div>;
}
