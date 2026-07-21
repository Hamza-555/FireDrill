import { useState, type FormEvent } from "react";
import { supabase } from "@/lib/supabase";

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (error) setError(error.message);
    setBusy(false);
  }

  return (
    <div className="grid h-full place-items-center p-6">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-4 rounded-xl border border-[--color-border] bg-[--color-surface] p-6"
      >
        <div>
          <h1 className="text-lg font-semibold">
            <span className="text-[--color-accent]">Fire</span>Drill
          </h1>
          <p className="mt-1 text-sm text-[--color-muted]">
            AI red team for your infrastructure.
          </p>
        </div>

        <label className="block space-y-1">
          <span className="text-sm text-[--color-muted]">Email</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-md border border-[--color-border] bg-[--color-bg] px-3 py-2 text-sm"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-sm text-[--color-muted]">Password</span>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-md border border-[--color-border] bg-[--color-bg] px-3 py-2 text-sm"
          />
        </label>

        {error && <p className="text-sm text-[--color-danger]">{error}</p>}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-[--color-accent] px-3 py-2 text-sm font-medium text-black disabled:opacity-60"
        >
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
