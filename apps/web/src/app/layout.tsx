import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";
import { LoginPage } from "./login";

const NAV = [
  { to: "/", label: "Overview" },
  { to: "/experiments", label: "Experiments" },
  { to: "/services", label: "Services" },
  { to: "/library", label: "Library" },
  { to: "/playbooks", label: "Playbooks" },
  { to: "/findings", label: "Findings" },
  { to: "/reports", label: "Reports" },
  { to: "/ai-spend", label: "AI Spend" },
  { to: "/settings", label: "Settings" },
] as const;

function OrgSwitcher() {
  const { orgs, currentOrg, setCurrentOrgId } = useOrg();

  if (!orgs.length) {
    return <span className="text-sm text-[--color-muted]">No orgs</span>;
  }

  return (
    <div className="flex items-center gap-2">
      <select
        aria-label="Current organization"
        value={currentOrg?.id ?? ""}
        onChange={(e) => setCurrentOrgId(e.target.value)}
        className="rounded-md border border-[--color-border] bg-[--color-surface] px-2 py-1 text-sm"
      >
        {orgs.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      {currentOrg && (
        // Role is visible because it gates the approval action on
        // remediations — viewers can watch but not approve.
        <span className="rounded border border-[--color-border] px-1.5 py-0.5 text-xs text-[--color-muted]">
          {currentOrg.role}
        </span>
      )}
    </div>
  );
}

/** Authenticated application shell. */
export function AppLayout() {
  const { session, loading, signOut } = useAuth();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  if (loading) {
    return (
      <div className="grid h-full place-items-center text-[--color-muted]">
        Loading…
      </div>
    );
  }
  if (!session) return <LoginPage />;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-6 border-b border-[--color-border] px-5 py-3">
        <Link to="/" className="font-semibold tracking-tight">
          <span className="text-[--color-accent]">Fire</span>Drill
        </Link>

        <nav className="flex gap-1">
          {NAV.map((item) => {
            const active =
              item.to === "/"
                ? pathname === "/"
                : pathname.startsWith(item.to);
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                  active
                    ? "bg-[--color-surface] text-[--color-fg]"
                    : "text-[--color-muted] hover:text-[--color-fg]"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-3">
          <OrgSwitcher />
          <button
            onClick={signOut}
            className="text-sm text-[--color-muted] hover:text-[--color-fg]"
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-auto p-5">
        <Outlet />
      </main>
    </div>
  );
}

/** Bare shell for routes that must render without a session (public report). */
export function PublicLayout() {
  return (
    <div className="h-full overflow-auto">
      <Outlet />
    </div>
  );
}
