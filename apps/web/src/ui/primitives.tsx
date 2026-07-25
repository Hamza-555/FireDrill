import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";

/**
 * The shared visual vocabulary. Every page composes from here so a "card" or a
 * "primary button" means one thing across the app — previously each page
 * re-declared its own `rounded-lg border p-4` and its own Note component, so
 * they drifted apart by a pixel at a time.
 *
 * House style: hairline borders, elevation by surface + shadow rather than
 * outline, and a violet glow that only appears on interaction.
 */

// ── Card ──────────────────────────────────────────────────────────────────

export function Card({
  children,
  className = "",
  interactive,
  glow,
  padded = true,
}: {
  children: ReactNode;
  className?: string;
  /** Lifts and picks up a violet edge on hover. Use for anything clickable. */
  interactive?: boolean;
  /** Persistent accent ring — for the one card that is currently the subject. */
  glow?: boolean;
  padded?: boolean;
}) {
  return (
    <div
      className={[
        "rounded-xl border border-border bg-surface/70 backdrop-blur-sm transition duration-200",
        padded ? "p-4" : "",
        interactive
          ? "hover:border-accent/25 hover:bg-surface hover:shadow-[0_0_40px_-8px_var(--color-accent)]"
          : "",
        glow
          ? "border-accent/30 shadow-[0_0_50px_-12px_var(--color-accent)]"
          : "",
        className,
      ].join(" ")}
    >
      {children}
    </div>
  );
}

/** Section heading — small, quiet, with an optional count and trailing action. */
export function SectionHeading({
  title,
  hint,
  count,
  action,
}: {
  title: string;
  hint?: string;
  count?: number;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-end gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h2 className="text-[0.8rem] font-semibold uppercase tracking-[0.08em] text-muted">
            {title}
          </h2>
          {count !== undefined && (
            <span className="rounded-full bg-elevated px-2 py-0.5 text-[0.7rem] font-medium tabular-nums text-muted">
              {count}
            </span>
          )}
        </div>
        {hint && <p className="mt-1 text-sm text-faint">{hint}</p>}
      </div>
      {action && <div className="ml-auto shrink-0">{action}</div>}
    </div>
  );
}

// ── KPI ───────────────────────────────────────────────────────────────────

/**
 * Number first, label under it. The Linear/Vercel reading order: the eye lands
 * on the value, then learns what it is. Reversed from the old stat card, which
 * made you read a label before you got any information.
 */
export function Kpi({
  label,
  value,
  to,
  tone = "default",
  sub,
}: {
  label: string;
  value: string | number;
  to?: string;
  tone?: "default" | "accent" | "danger" | "ok" | "ember";
  sub?: ReactNode;
}) {
  const valueTone = {
    default: "text-fg",
    accent: "text-accent-hi",
    danger: "text-danger",
    ok: "text-ok",
    ember: "text-ember",
  }[tone];

  const body = (
    <>
      <div
        className={`text-[1.75rem] font-semibold leading-none tracking-tight tabular-nums ${valueTone}`}
      >
        {value}
      </div>
      <div className="mt-2 text-sm text-muted">{label}</div>
      {sub && <div className="mt-1 text-xs text-faint">{sub}</div>}
    </>
  );

  const cls =
    "block rounded-xl border border-border bg-surface/70 p-4 transition duration-200";

  if (!to) return <div className={cls}>{body}</div>;
  return (
    <Link
      to={to}
      className={`${cls} hover:border-accent/25 hover:bg-surface hover:shadow-[0_0_40px_-8px_var(--color-accent)]`}
    >
      {body}
    </Link>
  );
}

// ── Button ────────────────────────────────────────────────────────────────

type Variant = "primary" | "secondary" | "ghost" | "danger" | "success";

const VARIANT: Record<Variant, string> = {
  // The one gradient in the app that isn't decorative: it marks THE action.
  primary:
    "bg-gradient-to-r from-accent to-accent-2 text-white shadow-[0_4px_24px_-6px_var(--color-accent)] hover:brightness-110",
  secondary:
    "border border-border-strong bg-elevated text-fg hover:border-accent/35 hover:bg-surface",
  ghost: "text-muted hover:bg-surface hover:text-fg",
  danger:
    "border border-danger/40 text-danger hover:bg-danger/10",
  success:
    "border border-ok/40 text-ok hover:bg-ok/10",
};

const SIZE = {
  sm: "px-2.5 py-1.5 text-xs gap-1.5",
  md: "px-3.5 py-2 text-sm gap-2",
  lg: "px-5 py-3 text-[0.95rem] gap-2.5",
};

export function Button({
  children,
  variant = "secondary",
  size = "md",
  className = "",
  ...rest
}: {
  children: ReactNode;
  variant?: Variant;
  size?: keyof typeof SIZE;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className={[
        "inline-flex items-center justify-center rounded-lg font-medium transition duration-200",
        "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:brightness-100",
        VARIANT[variant],
        SIZE[size],
        className,
      ].join(" ")}
    >
      {children}
    </button>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current/30 border-t-current ${className}`}
    />
  );
}

// ── Chips ─────────────────────────────────────────────────────────────────

/** Small neutral tag. For metadata that isn't a status. */
export function Chip({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border border-border bg-elevated px-1.5 py-0.5 text-xs text-muted ${className}`}
    >
      {children}
    </span>
  );
}

/** Monospace token — action types, metric names, container names. */
export function Mono({ children }: { children: ReactNode }) {
  return (
    <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-xs text-muted">
      {children}
    </code>
  );
}

// ── Empty / error states ──────────────────────────────────────────────────

/**
 * One component for "nothing here yet" and "that failed". Every page had its
 * own copy of this; they disagreed on padding, tone, and border style.
 */
export function Note({
  children,
  tone = "muted",
  icon,
}: {
  children: ReactNode;
  tone?: "muted" | "error" | "ok" | "warn";
  icon?: ReactNode;
}) {
  const cls = {
    muted:
      "border-dashed border-border-strong bg-surface/40 text-muted",
    error: "border-danger/30 bg-danger/8 text-danger",
    ok: "border-ok/30 bg-ok/8 text-ok",
    // Not an error: something is out of date or degraded, and the page is
    // saying so rather than quietly presenting a stale view as current.
    warn: "border-warn/30 bg-warn/8 text-warn",
  }[tone];

  return (
    <div
      className={`flex items-center gap-3 rounded-xl border p-6 text-sm ${cls}`}
    >
      {icon && <span className="shrink-0 text-lg opacity-80">{icon}</span>}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

// ── Score ─────────────────────────────────────────────────────────────────

/**
 * A 0–100 score as a number plus a proportional bar. The bar is what makes a
 * column of scores scannable — 46 and 90 look similar as digits and obviously
 * different as bars.
 */
export function ScoreBar({
  value,
  width = "w-24",
}: {
  value: number | null;
  width?: string;
}) {
  if (value === null) {
    return <span className="text-sm text-faint">—</span>;
  }
  const tone =
    value >= 80
      ? "var(--color-ok)"
      : value >= 50
        ? "var(--color-warn)"
        : "var(--color-danger)";

  return (
    <span className="inline-flex items-center gap-2.5">
      <span
        className="text-sm font-semibold tabular-nums"
        style={{ color: tone }}
      >
        {value.toFixed(0)}
      </span>
      <span
        className={`h-1.5 ${width} overflow-hidden rounded-full bg-elevated`}
      >
        <span
          className="block h-full rounded-full transition-all duration-500"
          style={{ width: `${Math.max(2, Math.min(100, value))}%`, background: tone }}
        />
      </span>
    </span>
  );
}
