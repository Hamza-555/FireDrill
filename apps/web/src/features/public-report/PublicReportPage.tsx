import { useParams } from "@tanstack/react-router";
import { Page, Placeholder } from "@/app/page";

/**
 * Public, unauthenticated report view (/r/$slug).
 *
 * Rendered outside AppLayout so it never hits the auth gate. Reads a report by
 * share_slug — which means migration 0006 needs an RLS policy allowing
 * anonymous select on reports BY SLUG ONLY. Do not widen that to a general
 * read policy on the reports table.
 */
export function PublicReportPage() {
  // strict:false — this route hangs off a PATHLESS layout route, so its
  // generated id is not the literal "/r/$slug" and a `from` lookup throws
  // "Could not find an active match". Swap to getRouteApi(<real id>) if we
  // want typed params here later.
  const { slug } = useParams({ strict: false });

  return (
    <Page title="Resilience Report" subtitle={slug}>
      <Placeholder note="Day 4 wing: fetch the report by share_slug and render its markdown. No auth, no org switcher, no nav." />
    </Page>
  );
}
