import { Page, Placeholder } from "@/app/page";

export function FindingsPage() {
  return (
    <Page
      title="Findings"
      subtitle="Resilience gaps and observability blind spots, with evidence."
    >
      <Placeholder note="Day 3: findings grouped by kind (resilience_gap / observability_gap) and severity, each with its explanation and links back to the evidence in SigNoz." />
    </Page>
  );
}
