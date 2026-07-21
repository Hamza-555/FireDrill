import { useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { Markdown } from "./markdown";

/**
 * Public, unauthenticated report view (/r/$slug).
 *
 * Rendered outside AppLayout so it never hits the auth gate. Reads a report by
 * share_slug — allowed by the "reports: public read" RLS policy (migration
 * 0006): the slug is an unguessable capability, so anyone holding the link can
 * read that one report and nothing else.
 */
interface ReportRow {
  content_md: string;
  generated_at: string;
}

function useReport(slug: string | undefined) {
  return useQuery({
    queryKey: ["public-report", slug],
    enabled: !!slug,
    queryFn: async (): Promise<ReportRow | null> => {
      const { data, error } = await supabase
        .from("reports")
        .select("content_md, generated_at")
        .eq("share_slug", slug!)
        .maybeSingle();
      if (error) throw error;
      return data as ReportRow | null;
    },
  });
}

export function PublicReportPage() {
  // strict:false — this route hangs off a PATHLESS layout route, so its
  // generated id is not the literal "/r/$slug" and a `from` lookup throws.
  const { slug } = useParams({ strict: false });
  const { data, isLoading, error } = useReport(slug);

  return (
    <div className="min-h-full bg-[--color-bg]">
      <header className="border-b border-[--color-border] px-6 py-3">
        <span className="font-semibold tracking-tight">
          <span className="text-[--color-accent]">Fire</span>Drill
        </span>
      </header>

      <main className="mx-auto max-w-3xl px-6 py-10">
        {isLoading && (
          <p className="text-sm text-[--color-muted]">Loading report…</p>
        )}
        {error && (
          <p className="text-sm text-[--color-danger]">
            Failed to load report: {(error as Error).message}
          </p>
        )}
        {!isLoading && !error && !data && (
          <div className="rounded-lg border border-dashed border-[--color-border] p-8 text-sm text-[--color-muted]">
            No report found for this link. It may have been removed, or the URL
            is incorrect.
          </div>
        )}
        {data && (
          <article>
            <Markdown source={data.content_md} />
          </article>
        )}
      </main>
    </div>
  );
}
