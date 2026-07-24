import { useState, type FormEvent } from "react";
import { supabase } from "@/lib/supabase";
import { Logo } from "./layout";
import { Button, Spinner } from "@/ui/primitives";

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setError(error.message);
    setBusy(false);
  }

  return (
    <div className="grid h-full place-items-center p-6">
      <div className="w-full max-w-sm">
        <div className="mb-7 text-center">
          <div className="mb-4 flex justify-center">
            <div className="rounded-2xl border border-accent/25 bg-surface p-3 shadow-[0_0_50px_-12px_var(--color-accent)]">
              <Logo size={30} />
            </div>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">
            <span className="bg-gradient-to-r from-accent-hi to-accent-2 bg-clip-text text-transparent">
              Fire
            </span>
            Drill
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            AI red team for your infrastructure.
          </p>
        </div>

        <form
          onSubmit={onSubmit}
          className="space-y-4 rounded-2xl border border-border bg-surface/70 p-6 backdrop-blur-sm"
        >
          <label className="block space-y-1.5">
            <span className="text-xs font-medium uppercase tracking-wide text-muted">
              Email
            </span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-border bg-bg px-3 py-2.5 text-sm outline-none transition placeholder:text-faint focus:border-accent/50"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium uppercase tracking-wide text-muted">
              Password
            </span>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-border bg-bg px-3 py-2.5 text-sm outline-none transition focus:border-accent/50"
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
            disabled={busy}
            className="w-full"
          >
            {busy ? (
              <>
                <Spinner />
                Signing in…
              </>
            ) : (
              "Sign in"
            )}
          </Button>
        </form>

        <p className="mt-6 text-center text-xs leading-relaxed text-faint">
          Chaos experiments run against demo containers only, behind a
          whitelist. Fixes reach SigNoz only after a human approves them.
        </p>
      </div>
    </div>
  );
}
