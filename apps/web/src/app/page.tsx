import type { ReactNode } from "react";

/** Shared page chrome so every stub reads the same until it's filled in. */
export function Page({
  title,
  subtitle,
  children,
  actions,
}: {
  title: string;
  subtitle?: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex items-start gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {subtitle && (
            <p className="mt-1 text-sm text-[--color-muted]">{subtitle}</p>
          )}
        </div>
        {actions && <div className="ml-auto">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

/** Marks a route that exists but isn't implemented yet. */
export function Placeholder({ note }: { note: string }) {
  return (
    <div className="rounded-lg border border-dashed border-[--color-border] p-8 text-sm text-[--color-muted]">
      {note}
    </div>
  );
}
