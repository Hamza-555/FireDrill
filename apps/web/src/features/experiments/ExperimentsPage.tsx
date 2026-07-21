import { Page, Placeholder } from "@/app/page";

export function ExperimentsPage() {
  return (
    <Page
      title="Experiments"
      subtitle="Chaos experiments the agent designed, ran, and audited."
    >
      <Placeholder note="Day 2: list experiments for the current org (status, service, action, time-to-detect), newest first. Row click opens the live timeline." />
    </Page>
  );
}
