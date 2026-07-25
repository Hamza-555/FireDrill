import { useState, type FormEvent } from "react";
import { supabase } from "@/lib/supabase";
import { Wordmark } from "./layout";
import { Button, Spinner } from "@/ui/primitives";

export function LoginPage() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);

    if (mode === "signup") {
      const { data, error } = await supabase.auth.signUp({ email, password });
      if (error) {
        setError(error.message);
      } else if (!data.session) {
        // Email confirmation is on for this project. Say so — otherwise the
        // form just clears and looks like it silently failed.
        setNotice(
          "Account created. Check your email for the confirmation link, then sign in.",
        );
        setMode("signin");
      }
      // With confirmation off, signUp returns a session and the auth listener
      // takes over from here. Invites are claimed in the org provider, which
      // runs for sign-up and sign-in alike.
      setBusy(false);
      return;
    }

    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setError(error.message);
    setBusy(false);
  }

  return (
    <div className="grid h-full place-items-center p-6">
      <div className="w-full max-w-sm">
        <div className="mb-7 text-center">
          <h1 className="mb-1 flex justify-center">
            <Wordmark className="h-12 w-auto drop-shadow-[0_0_40px_var(--color-accent)]" />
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
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              minLength={mode === "signup" ? 6 : undefined}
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

          {notice && (
            <p className="rounded-lg border border-ok/30 bg-ok/8 px-3 py-2 text-sm text-ok">
              {notice}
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
                {mode === "signup" ? "Creating account…" : "Signing in…"}
              </>
            ) : mode === "signup" ? (
              "Create account"
            ) : (
              "Sign in"
            )}
          </Button>

          <p className="text-center text-xs text-faint">
            {mode === "signin" ? "No account yet?" : "Already have an account?"}{" "}
            <button
              type="button"
              onClick={() => {
                setMode(mode === "signin" ? "signup" : "signin");
                setError(null);
                setNotice(null);
              }}
              className="font-medium text-accent-hi transition hover:underline"
            >
              {mode === "signin" ? "Create one" : "Sign in"}
            </button>
          </p>
        </form>

        <p className="mt-6 text-center text-xs leading-relaxed text-faint">
          Chaos experiments run against demo containers only, behind a
          whitelist. Fixes reach SigNoz only after a human approves them.
        </p>
      </div>
    </div>
  );
}
