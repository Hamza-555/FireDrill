import { useParams } from "@tanstack/react-router";
import { Page, Placeholder } from "@/app/page";

/**
 * THE DEMO CENTERPIECE.
 *
 * Renders experiment_events as a live timeline via Supabase Realtime: the
 * agent writes events as it works (planned -> injected -> impact_observed ->
 * alert_fired | alert_missed -> audit -> remediation_proposed -> approval ->
 * remediation_applied -> completed) and they appear here without a refresh.
 */
export function ExperimentDetailPage() {
  // strict:false — see PublicReportPage; this route also sits under a
  // pathless layout route.
  const { experimentId } = useParams({ strict: false });

  return (
    <Page title="Experiment" subtitle={experimentId}>
      <Placeholder note="Day 2: subscribe to experiment_events for this id over Supabase Realtime and render the event stream. Day 3 adds the approve/reject control on proposed remediations." />
    </Page>
  );
}
