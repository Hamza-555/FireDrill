import type { ReactNode } from "react";

/**
 * Shared page chrome. The title is deliberately large — a 20px heading made
 * every page read as a settings pane. At 30px the page announces itself, which
 * is what you want on a projector and in a screenshot.
 */
export function Page({
  title,
  subtitle,
  children,
  actions,
  wide,
}: {
  title: string;
  subtitle?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  /** Opt out of the reading-width cap — for editors and wide tables. */
  wide?: boolean;
}) {
  return (
    <div className={`mx-auto space-y-7 ${wide ? "max-w-[100rem]" : "max-w-6xl"}`}>
      <header className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-3xl font-semibold tracking-[-0.02em]">{title}</h1>
          {subtitle && (
            <p className="mt-2 max-w-3xl text-[0.95rem] leading-relaxed text-muted">
              {subtitle}
            </p>
          )}
        </div>
        {actions && <div className="shrink-0 pt-1">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

/** Marks a route that exists but isn't implemented yet. */
export function Placeholder({ note }: { note: string }) {
  return (
    <div className="rounded-xl border border-dashed border-border-strong bg-surface/40 p-8 text-sm text-muted">
      {note}
    </div>
  );
}
