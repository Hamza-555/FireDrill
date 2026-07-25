// What a signed-in account with no organization sees.
//
// This state was previously unreachable-by-design: users were created in the
// Supabase dashboard and attached to an org by hand in SQL, so everyone who
// could log in already belonged somewhere. The moment sign-up exists, the very
// first thing a new account hits is "you are in no org" — and an app shell
// with every page rendering "No organization selected" is a dead end, not an
// onboarding.
//
// Two honest exits, and no third:
//   - create an org (the `orgs: authed insert` policy allows it, and a trigger
//     makes the creator its admin), or
//   - wait for an invite, which is claimed automatically on the next load.
//
// There is deliberately no "join by org id" — that would be an open door into
// a workspace that can launch real chaos against real infrastructure.
import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { Button, Note, Spinner } from "@/ui/primitives";
import { Wordmark } from "./layout";

export function NoOrgPage() {
  const { session, signOut } = useAuth();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function createOrg(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);

    const { error } = await supabase.from("orgs").insert({ name: name.trim() });
    if (error) {
      setError(error.message);
      setBusy(false);
      return;
    }
    // The on_org_created trigger has already made this account the admin;
    // refetching membership is all that is left.
    await qc.invalidateQueries({ queryKey: ["orgs", session?.user.id] });
    setBusy(false);
  }

  return (
    <div className="grid h-full place-items-center p-6">
      <div className="w-full max-w-md">
        <div className="mb-7 text-center">
          <h1 className="mb-1 flex justify-center">
            <Wordmark className="h-10 w-auto drop-shadow-[0_0_40px_var(--color-accent)]" />
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            You're signed in as{" "}
            <span className="text-fg">{session?.user.email}</span>, but you're
            not in an organization yet.
          </p>
        </div>

        <form
          onSubmit={createOrg}
          className="space-y-4 rounded-2xl border border-border bg-surface/70 p-6 backdrop-blur-sm"
        >
          <label className="block space-y-1.5">
            <span className="text-xs font-medium uppercase tracking-wide text-muted">
              Organization name
            </span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Platform Team"
              className="w-full rounded-lg border border-border bg-bg px-3 py-2.5 text-sm outline-none transition placeholder:text-faint focus:border-accent/50"
            />
          </label>

          {error && (
            <p className="rounded-lg border border-danger/30 bg-danger/8 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}

          <Button
            type="submit"
            variant="primary"
            size="lg"
            disabled={busy || !name.trim()}
            className="w-full"
          >
            {busy && <Spinner />}
            Create organization
          </Button>

          <p className="text-center text-xs leading-relaxed text-faint">
            You'll be its admin. Everything in FireDrill is scoped to an
            organization, including who may launch chaos.
          </p>
        </form>

        <div className="mt-5">
          <Note icon="✉">
            Been invited instead? Ask the admin to send it to{" "}
            <span className="text-fg">{session?.user.email}</span> — it's picked
            up automatically next time this page loads.
          </Note>
        </div>

        <p className="mt-5 text-center text-xs text-faint">
          <button
            type="button"
            onClick={() => void signOut()}
            className="transition hover:text-muted hover:underline"
          >
            Sign out
          </button>
        </p>
      </div>
    </div>
  );
}
