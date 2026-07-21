import { Page, Placeholder } from "@/app/page";

export function ServicesPage() {
  return (
    <Page
      title="Services"
      subtitle="Topology discovered from traces, with resilience and observability scores."
    >
      <Placeholder note="Day 2: service catalog from the services table (populated by 01-recon). Day 4 wing: resilience / observability scorecards." />
    </Page>
  );
}
