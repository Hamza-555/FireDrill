import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { EMPTY_MONITORING, type MonitoringState } from "@firedrill/shared";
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
 * Identity, role, what each role may do, and whether the four moving parts are
 * actually up.
 *
 * Connection health reads the same monitoring_state row the Monitoring page
 * uses — the agent polls SigNoz, n8n and the runner every minute and mirrors
 * the result, because the browser holds none of those credentials. The agent's
 * OWN liveness is inferred from how fresh that row is: it is the process
 * writing it, so a stale row means nobody is home. That is a real signal, not
 * a heartbeat we had to invent.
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

  const { data: monitoring } = useQuery({
    queryKey: ["monitoring", currentOrg?.id],
    enabled: !!currentOrg?.id,
    refetchInterval: 30_000,
    queryFn: async (): Promise<MonitoringState | null> => {
      const { data, error } = await supabase
        .from("monitoring_state")
        .select("payload")
        .eq("org_id", currentOrg!.id)
        .maybeSingle();
      if (error) throw error;
      return (data?.payload as MonitoringState) ?? null;
    },
  });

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
            can="Launch audits, author playbooks, schedule recurring drills, and approve fixes into SigNoz and n8n."
          />
          <RoleRow
            role="viewer"
            can="Read experiments, findings, and reports. Cannot launch chaos or approve a fix."
          />
        </Card>
      </section>

      <Connections state={monitoring} />

      <Note icon="◷">
        Still to come: inviting and removing members from here. Roles are
        assigned in the database for now.
      </Note>
    </Page>
  );
}

/**
 * The four moving parts, and whether each is up.
 *
 * Worth being precise about what "up" means here, because two of these are
 * inferred rather than pinged. The agent's status comes from the age of the
 * row itself — it is the writer, so a stale row IS the agent being down. The
 * other three were pinged by the agent at that same moment, which means when
 * the agent is down their status is unknown rather than bad, and the panel
 * says so instead of showing three confident red dots.
 */
function Connections({ state }: { state: MonitoringState | null | undefined }) {
  const s = state ?? EMPTY_MONITORING;
  const ageMs = s.updated_at ? Date.now() - Date.parse(s.updated_at) : Infinity;
  // The agent refreshes every 60s; three missed cycles is not a blip.
  const agentUp = Number.isFinite(ageMs) && ageMs < 3 * 60_000;

  const rows: Array<{
    name: string;
    detail: string;
    up: boolean | null;
    href?: string;
    to?: string;
  }> = [
    {
      name: "FireDrill agent",
      detail: agentUp
        ? `Last check ${Math.max(0, Math.round(ageMs / 1000))}s ago`
        : s.updated_at
          ? "No refresh in over 3 minutes — the agent is not running"
          : "Has never reported",
      up: agentUp,
    },
    {
      name: "SigNoz",
      detail: agentUp
        ? s.signoz.reachable
          ? `${s.signoz.rules.length} alert rule${s.signoz.rules.length === 1 ? "" : "s"}, ${s.signoz.firing.length} firing`
          : "Unreachable at the last check"
        : "Unknown — the agent is the thing that checks",
      up: agentUp ? s.signoz.reachable : null,
      href: s.signoz.url || undefined,
    },
    {
      name: "n8n",
      detail: !s.n8n.configured
        ? "Not configured — watchdog remediation is unavailable"
        : agentUp
          ? s.n8n.reachable
            ? `${s.n8n.workflows.length} workflow${s.n8n.workflows.length === 1 ? "" : "s"}`
            : "Unreachable at the last check"
          : "Unknown — the agent is the thing that checks",
      up: !s.n8n.configured ? null : agentUp ? s.n8n.reachable : null,
      href: s.n8n.configured ? s.n8n.url || undefined : undefined,
    },
    {
      name: "Chaos runner",
      detail: agentUp
        ? s.runner.reachable
          ? `${s.runner.attackable} attackable container${s.runner.attackable === 1 ? "" : "s"}` +
            (s.runner.project ? ` in "${s.runner.project}"` : "") +
            (s.runner.denied.length ? ` · ${s.runner.denied.length} refused as harness` : "")
          : "Unreachable — no chaos can be injected"
        : "Unknown — the agent is the thing that checks",
      up: agentUp ? s.runner.reachable : null,
    },
  ];

  return (
    <section className="space-y-4">
      <SectionHeading
        title="Connections"
        hint="Mirrored by the agent once a minute — the browser holds none of these credentials."
        action={
          <Link
            to="/monitoring"
            className="text-xs text-accent-hi transition hover:underline"
          >
            Monitoring →
          </Link>
        }
      />
      <Card padded={false} className="divide-y divide-border">
        {rows.map((r) => (
          <div key={r.name} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <span
              aria-hidden
              className="h-2 w-2 shrink-0 rounded-full"
              style={{
                background:
                  r.up === null
                    ? "var(--color-faint)"
                    : r.up
                      ? "var(--color-ok)"
                      : "var(--color-danger)",
                boxShadow:
                  r.up === false ? "0 0 8px var(--color-danger)" : undefined,
              }}
            />
            <span className="w-36 shrink-0 font-medium">{r.name}</span>
            <span className="min-w-0 flex-1 text-sm text-muted">{r.detail}</span>
            {r.href && (
              <a
                href={r.href}
                target="_blank"
                rel="noreferrer noopener"
                className="shrink-0 text-xs text-accent-hi transition hover:underline"
              >
                open ↗
              </a>
            )}
          </div>
        ))}
      </Card>
    </section>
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
