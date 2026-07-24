import { useQuery } from "@tanstack/react-query";
import { Page } from "@/app/page";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";
import { supabase } from "@/lib/supabase";
import { Card, Chip, Note, SectionHeading } from "@/ui/primitives";

interface MemberRow {
  user_id: string;
  role: string;
}

/**
 * Read-only for now: identity, role, and what each role is allowed to do.
 * Member management and connection health are still to come — the page says so
 * plainly rather than showing controls that don't work.
 */
export function SettingsPage() {
  const { session } = useAuth();
  const { currentOrg } = useOrg();

  const { data: members = [] } = useQuery({
    queryKey: ["org-members", currentOrg?.id],
    enabled: !!currentOrg?.id,
    queryFn: async (): Promise<MemberRow[]> => {
      const { data, error } = await supabase
        .from("org_members")
        .select("user_id, role")
        .eq("org_id", currentOrg!.id);
      if (error) throw error;
      return (data ?? []) as MemberRow[];
    },
  });

  const byRole = members.reduce<Record<string, number>>((acc, m) => {
    acc[m.role] = (acc[m.role] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <Page title="Settings" subtitle={currentOrg?.name ?? "No organization selected"}>
      <section className="space-y-4">
        <SectionHeading title="You" />
        <Card className="space-y-3">
          <Row label="Signed in as" value={session?.user.email ?? "—"} />
          <Row
            label="Role in this org"
            value={
              currentOrg ? (
                <Chip className="border-accent/30 text-accent-hi">
                  {currentOrg.role}
                </Chip>
              ) : (
                "—"
              )
            }
          />
          <Row
            label="Members"
            value={
              members.length ? (
                <span className="flex flex-wrap gap-1.5">
                  {Object.entries(byRole).map(([role, n]) => (
                    <Chip key={role}>
                      {n} {role}
                      {n === 1 ? "" : "s"}
                    </Chip>
                  ))}
                </span>
              ) : (
                "—"
              )
            }
          />
        </Card>
      </section>

      <section className="space-y-4">
        <SectionHeading
          title="What each role can do"
          hint="Enforced by row-level security in Postgres, not just by the UI."
        />
        <Card padded={false} className="divide-y divide-border">
          <RoleRow
            role="admin"
            can="Everything an operator can, plus org membership."
          />
          <RoleRow
            role="operator"
            can="Launch audits, author playbooks, approve fixes into SigNoz."
          />
          <RoleRow
            role="viewer"
            can="Read experiments, findings, and reports. Cannot launch chaos or approve a fix."
          />
        </Card>
      </section>

      <Note icon="◷">
        Still to come: SigNoz connection status, runner health, and scheduled
        recurring drills.
      </Note>
    </Page>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <span className="w-40 shrink-0 text-faint">{label}</span>
      <span className="min-w-0">{value}</span>
    </div>
  );
}

function RoleRow({ role, can }: { role: string; can: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-3 px-4 py-3">
      <code className="w-24 shrink-0 font-mono text-xs text-accent-hi">
        {role}
      </code>
      <span className="min-w-0 flex-1 text-sm leading-relaxed text-muted">
        {can}
      </span>
    </div>
  );
}
