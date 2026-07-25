// Who is in this organization, and who may let someone else in.
//
// Membership was previously SQL-only: rows inserted by hand, roles changed by
// hand. That is not a workable answer once anyone can sign up, and it is a
// strange gap in a product whose central safety story is "an operator has to
// approve this".
//
// Invites are email-addressed rows, not emails. No SMTP, no service-role key
// in the browser, no token to leak: an admin pre-authorises an address, and
// `claim_org_invites()` attaches it the next time that person loads the app.
// It works in both orders — invite first, or sign up first — which matters
// because you cannot control which one a colleague does.
//
// Names come from `profiles`, mirrored out of auth.users by trigger, because
// RLS rightly will not let the browser read the auth schema. Without it a
// member list can prove three people exist and not say who.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";
import { Button, Card, Chip, Note, SectionHeading, Spinner } from "@/ui/primitives";

const ROLES = ["admin", "operator", "viewer"] as const;
type Role = (typeof ROLES)[number];

interface MemberRow {
  user_id: string;
  role: Role;
  profile: { email: string | null } | null;
}

interface InviteRow {
  id: string;
  email: string;
  role: Role;
  created_at: string;
}

export function Members() {
  const { session } = useAuth();
  const { currentOrg } = useOrg();
  const orgId = currentOrg?.id;
  const isAdmin = currentOrg?.role === "admin";
  const qc = useQueryClient();

  const { data: members = [] } = useQuery({
    queryKey: ["org-members", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<MemberRow[]> => {
      const { data, error } = await supabase
        .from("org_members")
        .select("user_id, role, profile:profiles(email)")
        .eq("org_id", orgId!);
      if (error) throw error;
      return (data ?? []) as unknown as MemberRow[];
    },
  });

  const { data: invites = [] } = useQuery({
    queryKey: ["org-invites", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<InviteRow[]> => {
      const { data, error } = await supabase
        .from("org_invites")
        .select("id, email, role, created_at")
        .eq("org_id", orgId!)
        .is("accepted_at", null)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as InviteRow[];
    },
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["org-members", orgId] });
    qc.invalidateQueries({ queryKey: ["org-invites", orgId] });
  };

  const adminCount = members.filter((m) => m.role === "admin").length;

  const setRole = useMutation({
    mutationFn: async (v: { userId: string; role: Role }) => {
      const { error } = await supabase
        .from("org_members")
        .update({ role: v.role })
        .eq("org_id", orgId!)
        .eq("user_id", v.userId);
      if (error) throw error;
    },
    onSuccess: refresh,
  });

  const removeMember = useMutation({
    mutationFn: async (userId: string) => {
      const { error } = await supabase
        .from("org_members")
        .delete()
        .eq("org_id", orgId!)
        .eq("user_id", userId);
      if (error) throw error;
    },
    onSuccess: refresh,
  });

  const revokeInvite = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("org_invites").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: refresh,
  });

  return (
    <>
      <section className="space-y-4">
        <SectionHeading
          title="Members"
          count={members.length}
          hint="Roles are enforced by row-level security in Postgres, so changing one here changes what that person can actually do — not just what they can see."
        />
        <Card padded={false} className="divide-y divide-border">
          {members.map((m) => {
            const isSelf = m.user_id === session?.user.id;
            // Removing or demoting the last admin locks the org permanently:
            // nobody left can manage membership, and there is no support desk.
            const lastAdmin = m.role === "admin" && adminCount === 1;
            return (
              <div
                key={m.user_id}
                className="flex flex-wrap items-center gap-3 px-4 py-3"
              >
                <span className="min-w-0 flex-1 truncate text-sm">
                  {m.profile?.email ?? (
                    <span className="font-mono text-xs text-faint">
                      {m.user_id.slice(0, 8)}…
                    </span>
                  )}
                  {isSelf && <span className="ml-2 text-xs text-faint">you</span>}
                </span>

                {isAdmin && !lastAdmin ? (
                  <select
                    value={m.role}
                    onChange={(e) =>
                      setRole.mutate({
                        userId: m.user_id,
                        role: e.target.value as Role,
                      })
                    }
                    className="rounded-lg border border-border bg-elevated px-2 py-1 text-xs outline-none focus:border-accent"
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Chip className="border-accent/30 text-accent-hi">{m.role}</Chip>
                )}

                {isAdmin && !lastAdmin && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => removeMember.mutate(m.user_id)}
                  >
                    Remove
                  </Button>
                )}
                {lastAdmin && (
                  <span className="text-xs text-faint">last admin</span>
                )}
              </div>
            );
          })}
        </Card>
      </section>

      {invites.length > 0 && (
        <section className="space-y-4">
          <SectionHeading
            title="Pending invites"
            count={invites.length}
            hint="Claimed automatically the next time that address signs in — whether the account already exists or is made afterwards."
          />
          <Card padded={false} className="divide-y divide-border">
            {invites.map((i) => (
              <div key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1 truncate text-sm">{i.email}</span>
                <Chip>{i.role}</Chip>
                <span className="text-xs text-faint">
                  {new Date(i.created_at).toLocaleDateString()}
                </span>
                {isAdmin && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => revokeInvite.mutate(i.id)}
                  >
                    Revoke
                  </Button>
                )}
              </div>
            ))}
          </Card>
        </section>
      )}

      {isAdmin && <InviteForm orgId={orgId} userId={session?.user.id} onDone={refresh} />}
    </>
  );
}

function InviteForm({
  orgId,
  userId,
  onDone,
}: {
  orgId: string | undefined;
  userId: string | undefined;
  onDone: () => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const invite = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("org_invites").insert({
        org_id: orgId,
        // Stored lowercase because the claim matches lowercase — an invite to
        // Someone@Example.com must find someone@example.com.
        email: email.trim().toLowerCase(),
        role,
        invited_by: userId ?? null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      setOk(`Invited ${email.trim().toLowerCase()} as ${role}.`);
      setErr(null);
      setEmail("");
      onDone();
    },
    onError: (e) => {
      const m = (e as Error).message;
      setOk(null);
      setErr(
        m.includes("org_invites_pending_idx")
          ? "That address already has an outstanding invite to this organization."
          : m,
      );
    },
  });

  return (
    <section className="space-y-4">
      <SectionHeading
        title="Invite someone"
        hint="No email is sent — the invite attaches itself when they next sign in."
      />
      <Card className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[0.7rem] font-medium uppercase tracking-[0.08em] text-faint">
              Email
            </span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@company.com"
              className="w-72 rounded-lg border border-border bg-elevated px-3 py-2 text-sm outline-none focus:border-accent"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[0.7rem] font-medium uppercase tracking-[0.08em] text-faint">
              Role
            </span>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              className="rounded-lg border border-border bg-elevated px-3 py-2 text-sm outline-none focus:border-accent"
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>

          <Button
            variant="primary"
            onClick={() => invite.mutate()}
            disabled={!email.trim() || invite.isPending}
          >
            {invite.isPending && <Spinner />}
            Send invite
          </Button>
        </div>

        <p className="text-xs leading-relaxed text-faint">
          Default to <code>viewer</code>. An operator can launch chaos against
          your infrastructure and approve fixes into SigNoz and n8n.
        </p>

        {err && <Note tone="error">{err}</Note>}
        {ok && <Note tone="ok">{ok}</Note>}
      </Card>
    </section>
  );
}
