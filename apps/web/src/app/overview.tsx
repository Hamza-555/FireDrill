import { Page, Placeholder } from "@/app/page";
import { useOrg } from "@/lib/org";

export function OverviewPage() {
  const { currentOrg, loading } = useOrg();

  return (
    <Page
      title="Overview"
      subtitle={
        loading
          ? "Loading…"
          : currentOrg
            ? `${currentOrg.name} — resilience at a glance`
            : "No organization selected"
      }
    >
      <Placeholder note="Day 4: headline numbers — experiments run, blind spots found, fixes applied, detection coverage. This is the 'it attacked our system 14 times last night' panel." />
    </Page>
  );
}
