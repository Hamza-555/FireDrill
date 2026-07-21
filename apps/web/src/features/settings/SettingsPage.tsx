import { Page, Placeholder } from "@/app/page";
import { useOrg } from "@/lib/org";

export function SettingsPage() {
  const { currentOrg } = useOrg();

  return (
    <Page title="Settings" subtitle={currentOrg?.name}>
      <Placeholder note="Day 4: org members and roles, SigNoz connection status, runner health, experiment schedule." />
    </Page>
  );
}
