import { useId } from "react";
import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useOrg } from "@/lib/org";
import { LoginPage } from "./login";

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
 * The flame mark. Vector, so it stays crisp on a projector.
 *
 * The gradient id comes from useId: two Logos on one page (header + a card,
 * say) would otherwise both define `#fd-mark`, and every instance would resolve
 * to whichever one the document happened to paint first.
 */
export function Logo({ size = 22 }: { size?: number }) {
  const gradientId = `fd-mark-${useId()}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      className="shrink-0"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--color-accent-hi)" />
          <stop offset="55%" stopColor="var(--color-accent)" />
          <stop offset="100%" stopColor="var(--color-accent-2)" />
        </linearGradient>
      </defs>
      {/* A flame that is also a downward "drill" — the two ideas in the name. */}
      <path
        d="M12 2.5c2.6 3.4 6 5.6 6 9.7a6 6 0 0 1-12 0c0-1.6.5-2.8 1.3-4 .3 1.2.9 2 1.8 2.5.2-3 1.3-5.6 2.9-8.2Z"
        fill={`url(#${gradientId})`}
      />
      <circle cx="12" cy="14.6" r="2.5" fill="var(--color-bg)" opacity="0.55" />
    </svg>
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
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  if (loading) {
    return (
      <div className="grid h-full place-items-center text-sm text-muted">
        Loading…
      </div>
    );
  }
  if (!session) return <LoginPage />;

  const isActive = (to: string) =>
    to === "/" ? pathname === "/" : pathname.startsWith(to);

  return (
    <div className="flex h-full">
      <aside className="flex w-[15rem] shrink-0 flex-col border-r border-border bg-bg/60 backdrop-blur-xl">
        <Link
          to="/"
          className="flex items-center gap-2.5 px-5 py-5 text-[0.95rem] font-semibold tracking-tight"
        >
          <Logo />
          <span>
            <span className="bg-gradient-to-r from-accent-hi to-accent-2 bg-clip-text text-transparent">
              Fire
            </span>
            Drill
          </span>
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
