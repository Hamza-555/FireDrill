import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";
import { LoginPage } from "./login";
import { NoOrgPage } from "./onboarding";

/**
 * Grouped sidebar rather than a flat row of nine tabs. The grouping is the
 * product's story in order: watch what's happening → read what it found →
 * change what it does next. A flat nav made "AI Spend" and "Experiments" look
 * like peers, which they aren't.
 */
const NAV_GROUPS = [
  {
    label: "Operate",
    items: [
      { to: "/", label: "Overview", icon: "◈" },
      { to: "/experiments", label: "Experiments", icon: "◉" },
      { to: "/findings", label: "Findings", icon: "◭" },
    ],
  },
  {
    label: "Configure",
    items: [
      { to: "/playbooks", label: "Playbooks", icon: "◫" },
      { to: "/schedules", label: "Schedules", icon: "◷" },
      { to: "/library", label: "Library", icon: "◇" },
      { to: "/services", label: "Services", icon: "⬡" },
      { to: "/monitoring", label: "Monitoring", icon: "◎" },
    ],
  },
  {
    label: "Evidence",
    items: [
      { to: "/reports", label: "Reports", icon: "▤" },
      { to: "/ai-spend", label: "AI Spend", icon: "◐" },
    ],
  },
] as const;

/**
 * The brand mark on its own — the hexagon flame. For tight spots where the
 * wordmark would not be legible.
 *
 * These replaced a hand-drawn inline SVG placeholder. The real asset is a
 * transparent PNG keyed off its original near-black backing (ImageMagick,
 * `-fuzz 25% -transparent`), which preserves the flame's gradient and glow —
 * a luminance-based alpha mask was tried first and dimmed the colours, because
 * alpha compositing multiplies additive glow art down rather than adding it.
 */
export function Mark({ className = "h-5 w-auto" }: { className?: string }) {
  return <img src="/mark.png" alt="" aria-hidden className={`shrink-0 ${className}`} />;
}

/** Full lockup: mark + "FireDrill AI". */
export function Wordmark({ className = "h-7 w-auto" }: { className?: string }) {
  return (
    <img src="/logo.png" alt="FireDrill AI" className={`shrink-0 ${className}`} />
  );
}

function OrgSwitcher() {
  const { orgs, currentOrg, setCurrentOrgId } = useOrg();

  if (!orgs.length) {
    return <span className="text-xs text-faint">No orgs</span>;
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[0.65rem] font-medium uppercase tracking-[0.1em] text-faint">
          Organization
        </span>
        {currentOrg && (
          // Role is visible because it gates the approval action on
          // remediations — viewers can watch but not approve.
          <span className="rounded-md border border-border bg-elevated px-1.5 py-0.5 text-[0.65rem] text-muted">
            {currentOrg.role}
          </span>
        )}
      </div>
      <select
        aria-label="Current organization"
        value={currentOrg?.id ?? ""}
        onChange={(e) => setCurrentOrgId(e.target.value)}
        className="w-full cursor-pointer rounded-lg border border-border bg-elevated px-2.5 py-1.5 text-sm text-fg transition hover:border-border-strong"
      >
        {orgs.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Authenticated application shell. */
export function AppLayout() {
  const { session, loading, signOut } = useAuth();
  const { orgs, loading: orgsLoading } = useOrg();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  if (loading) {
    return (
      <div className="grid h-full place-items-center text-sm text-muted">
        Loading…
      </div>
    );
  }
  if (!session) return <LoginPage />;

  // Signed in but in no organization — the state every brand-new account
  // starts in now that sign-up exists. Rendering the shell here would give
  // them a sidebar of pages that all say "No organization selected".
  if (orgsLoading) {
    return (
      <div className="grid h-full place-items-center text-sm text-muted">
        Loading…
      </div>
    );
  }
  if (!orgs.length) return <NoOrgPage />;

  const isActive = (to: string) =>
    to === "/" ? pathname === "/" : pathname.startsWith(to);

  return (
    <div className="flex h-full">
      <aside className="flex w-[15rem] shrink-0 flex-col border-r border-border bg-bg/60 backdrop-blur-xl">
        <Link
          to="/"
          className="flex items-center gap-2.5 px-5 py-5 text-[0.95rem] font-semibold tracking-tight"
        >
          <Wordmark className="h-8 w-auto" />
        </Link>

        <nav className="flex-1 space-y-6 overflow-y-auto px-3 pb-4">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="space-y-0.5">
              <div className="px-2.5 pb-1.5 text-[0.65rem] font-medium uppercase tracking-[0.1em] text-faint">
                {group.label}
              </div>
              {group.items.map((item) => {
                const active = isActive(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`relative flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition duration-150 ${
                      active
                        ? "bg-accent/12 font-medium text-fg"
                        : "text-muted hover:bg-surface hover:text-fg"
                    }`}
                  >
                    {active && (
                      <span
                        aria-hidden
                        className="absolute -left-3 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-accent-hi"
                        style={{ boxShadow: "0 0 8px var(--color-accent)" }}
                      />
                    )}
                    <span
                      aria-hidden
                      className={`w-4 text-center text-xs ${
                        active ? "text-accent-hi" : "text-faint"
                      }`}
                    >
                      {item.icon}
                    </span>
                    {item.label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="space-y-3 border-t border-border p-3">
          <OrgSwitcher />
          <div className="flex items-center justify-between gap-2 px-0.5">
            <Link
              to="/settings"
              className={`text-xs transition ${
                isActive("/settings")
                  ? "text-fg"
                  : "text-faint hover:text-fg"
              }`}
            >
              Settings
            </Link>
            <button
              onClick={signOut}
              className="text-xs text-faint transition hover:text-fg"
            >
              Sign out
            </button>
          </div>
        </div>
      </aside>

      <main className="min-h-0 min-w-0 flex-1 overflow-auto px-8 py-8">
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
