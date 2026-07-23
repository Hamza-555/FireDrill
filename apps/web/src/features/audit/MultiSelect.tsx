import { useEffect, useRef, useState } from "react";

export interface MultiSelectOption {
  value: string;
  label: string;
  /** Secondary line, e.g. what a fault does or a service's traffic. */
  hint?: string;
  /** Disabled options stay visible with their reason — an empty list is a
   *  worse answer than "here it is, and here's why you can't pick it". */
  disabled?: boolean;
  disabledReason?: string;
}

/**
 * A checkbox dropdown with select-all. Closes on outside click or Escape.
 *
 * Selection semantics: an EMPTY selection means "no constraint" (everything is
 * eligible), not "nothing". The trigger label says so explicitly, because an
 * empty multi-select otherwise reads as a mistake.
 */
export function MultiSelect({
  label,
  options,
  selected,
  onChange,
  emptyMeans = "All",
  disabled,
}: {
  label: string;
  options: MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  emptyMeans?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onDocMouseDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selectable = options.filter((o) => !o.disabled);
  const allSelected =
    selectable.length > 0 && selectable.every((o) => selected.includes(o.value));

  function toggle(value: string) {
    onChange(
      selected.includes(value)
        ? selected.filter((v) => v !== value)
        : [...selected, value],
    );
  }

  const summary =
    selected.length === 0
      ? `${emptyMeans} (${selectable.length})`
      : selected.length === selectable.length
        ? `All ${selectable.length}`
        : `${selected.length} selected`;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="inline-flex min-w-[11rem] items-center justify-between gap-2 rounded-md border border-[--color-border] bg-[--color-surface] px-3 py-2 text-sm transition hover:bg-[--color-bg] disabled:opacity-50"
      >
        <span className="flex flex-col items-start leading-tight">
          <span className="text-[0.65rem] uppercase tracking-wide text-[--color-muted]">
            {label}
          </span>
          <span className="font-medium">{summary}</span>
        </span>
        <Chevron open={open} />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 z-20 mt-1 max-h-80 w-80 overflow-y-auto rounded-md border border-[--color-border] bg-[--color-bg] p-1 shadow-lg"
        >
          <button
            type="button"
            onClick={() => onChange(allSelected ? [] : selectable.map((o) => o.value))}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs font-semibold text-[--color-accent] hover:bg-[--color-surface]"
          >
            {allSelected ? "Clear all" : "Select all"}
          </button>
          <div className="my-1 border-t border-[--color-border]" />

          {options.length === 0 && (
            <p className="px-2 py-3 text-xs text-[--color-muted]">
              Nothing to choose yet.
            </p>
          )}

          {options.map((o) => {
            const checked = selected.includes(o.value);
            return (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={checked}
                disabled={o.disabled}
                onClick={() => toggle(o.value)}
                title={o.disabled ? o.disabledReason : undefined}
                className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-[--color-surface] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
              >
                <span
                  aria-hidden
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[0.6rem] ${
                    checked
                      ? "border-[--color-accent] bg-[--color-accent] text-white"
                      : "border-[--color-border]"
                  }`}
                >
                  {checked ? "✓" : ""}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{o.label}</span>
                  {(o.disabled ? o.disabledReason : o.hint) && (
                    <span className="block text-xs text-[--color-muted]">
                      {o.disabled ? o.disabledReason : o.hint}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden
      className={`text-[--color-muted] transition-transform ${open ? "rotate-180" : ""}`}
    >
      ▾
    </span>
  );
}
