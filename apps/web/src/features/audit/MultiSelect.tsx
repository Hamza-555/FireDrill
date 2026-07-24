import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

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
 * The menu renders in a PORTAL, positioned with `fixed` from the trigger's
 * bounding rect. It has to: the trigger lives inside the audit hero
 * (`overflow-hidden`, to contain its glow) and inside playbook Cards
 * (`backdrop-blur`, which establishes a clipping context) — an absolutely
 * positioned menu would be clipped by either. A portal escapes both.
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
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);

  // Track the trigger's position while open so the portal menu stays glued to
  // it through scrolling and resizing.
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      if (triggerRef.current) setRect(triggerRef.current.getBoundingClientRect());
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onDocPointerDown(e: PointerEvent) {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDocPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDocPointerDown);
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

  // Decide whether the menu opens downward or upward based on room below, so it
  // never falls off the bottom of a short viewport.
  const menuMaxH = 320;
  const openUp =
    !!rect && rect.bottom + menuMaxH > window.innerHeight && rect.top > menuMaxH;

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`inline-flex min-w-[11rem] items-center justify-between gap-2 rounded-lg border bg-elevated px-3 py-2 text-sm transition disabled:opacity-50 ${
          open
            ? "border-accent/45"
            : "border-border hover:border-border-strong"
        }`}
      >
        <span className="flex flex-col items-start leading-tight">
          <span className="text-[0.65rem] uppercase tracking-wide text-muted">
            {label}
          </span>
          <span className="font-medium">{summary}</span>
        </span>
        <Chevron open={open} />
      </button>

      {open &&
        rect &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: "fixed",
              left: rect.left,
              width: Math.max(rect.width, 288),
              ...(openUp
                ? { bottom: window.innerHeight - rect.top + 6 }
                : { top: rect.bottom + 6 }),
              maxHeight: menuMaxH,
            }}
            className="z-50 overflow-y-auto rounded-xl border border-border-strong bg-surface p-1.5 shadow-2xl shadow-black/60"
          >
            <button
              type="button"
              onClick={() =>
                onChange(allSelected ? [] : selectable.map((o) => o.value))
              }
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-semibold text-accent-hi transition hover:bg-elevated"
            >
              {allSelected ? "Clear all" : "Select all"}
            </button>
            <div className="my-1.5 border-t border-border" />

            {options.length === 0 && (
              <p className="px-2 py-3 text-xs text-muted">Nothing to choose yet.</p>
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
                  className="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                >
                  <span
                    aria-hidden
                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[0.3rem] border text-[0.6rem] transition ${
                      checked
                        ? "border-transparent bg-accent text-white shadow-[0_0_10px_-2px_var(--color-accent)]"
                        : "border-border-strong"
                    }`}
                  >
                    {checked ? "✓" : ""}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{o.label}</span>
                    {(o.disabled ? o.disabledReason : o.hint) && (
                      <span className="block text-xs text-faint">
                        {o.disabled ? o.disabledReason : o.hint}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden
      className={`text-muted transition-transform ${open ? "rotate-180" : ""}`}
    >
      ▾
    </span>
  );
}
