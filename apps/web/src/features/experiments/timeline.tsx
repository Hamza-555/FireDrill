// Presentation for the experiment timeline: per-event glyph, color, and the
// one-line human summary. Kept separate so the list and detail pages agree.
//
// Colors follow the app-wide contract (index.css): ember means a fault is
// being injected, violet means the agent is reasoning, red means the monitoring
// missed something. `alert_missed` is flagged `emphasis` because it is the
// moment the product exists to produce — it should be impossible to skim past.

export interface EventMeta {
  label: string;
  glyph: string;
  color: string;
  /** Renders the row as a callout rather than a plain line. */
  emphasis?: "danger" | "ok";
}

// One entry per experiment_event_type (migration 0003).
export const EVENT_META: Record<string, EventMeta> = {
  planned: { label: "Experiment planned", glyph: "○", color: "var(--color-faint)" },
  injected: { label: "Fault injected", glyph: "✳", color: "var(--color-ember)" },
  impact_observed: {
    label: "Impact observed",
    glyph: "◈",
    color: "var(--color-info)",
  },
  alert_fired: {
    label: "Alert fired",
    glyph: "✓",
    color: "var(--color-ok)",
    emphasis: "ok",
  },
  alert_missed: {
    label: "No alert fired",
    glyph: "✕",
    color: "var(--color-danger)",
    emphasis: "danger",
  },
  audit: { label: "Audited", glyph: "◆", color: "var(--color-accent-hi)" },
  remediation_proposed: {
    label: "Fix proposed",
    glyph: "◇",
    color: "var(--color-warn)",
  },
  approval: { label: "Approved", glyph: "✓", color: "var(--color-accent-hi)" },
  remediation_applied: {
    label: "Fix applied in SigNoz",
    glyph: "✓",
    color: "var(--color-ok)",
    emphasis: "ok",
  },
  completed: { label: "Completed", glyph: "●", color: "var(--color-faint)" },
};

export function eventMeta(type: string): EventMeta {
  return (
    EVENT_META[type] ?? {
      label: type,
      glyph: "•",
      color: "var(--color-faint)",
    }
  );
}

// Turn an event body into a short human line, per type. Falls back to compact
// key/value pairs so an unrecognized shape still shows something useful.
export function summarizeEvent(type: string, body: Record<string, unknown>): string {
  const b = body as Record<string, any>;
  switch (type) {
    case "planned":
      return `${b.action_type ?? "?"} on ${b.service ?? "?"} — ${b.hypothesis ?? ""}`;
    case "injected":
      return b.ok === false
        ? `injection failed: ${b.error ?? "unknown"}`
        : `${b.action_type ?? "?"} → ${b.target_container ?? "?"} (${b.detail ?? ""})`;
    case "impact_observed": {
      const i = b.impact ?? {};
      const p99 = `p99 ${fmt(i.p99_latency_ms_before)}ms → ${fmt(i.p99_latency_ms_during)}ms`;
      const err = `errors ${pct(i.error_rate_before)} → ${pct(i.error_rate_during)}`;
      const target = `${p99}, ${err}, ${i.error_log_count_during ?? 0} error logs`;

      // Telemetry blackout beats every other line. When the whole system stops
      // reporting at once, the per-service numbers are not just uninteresting —
      // they are actively misleading, because "0% errors" is what perfect
      // health and total blindness both look like.
      const spansBefore = Number(i.total_spans_before ?? 0);
      const spansDuring = Number(i.total_spans_during ?? 0);
      if (spansBefore > 0 && spansDuring < spansBefore * 0.25) {
        return (
          `telemetry blackout — ${fmt(spansBefore)} → ${fmt(spansDuring)} spans across the system, ` +
          `${i.services_reporting_before ?? 0} → ${i.services_reporting_during ?? 0} services still reporting`
        );
      }

      // Some faults barely register on the service they hit — killing a
      // container makes it stop emitting, and a proxy-served delay leaves its
      // spans untouched. Without the upstream line those runs read as "nothing
      // happened", when the callers are where the outage actually showed.
      const moved = (Array.isArray(i.callers) ? i.callers : []).filter(
        (c: any) =>
          c.error_count_during > c.error_count_before + 2 ||
          c.p99_latency_ms_during > c.p99_latency_ms_before * 2 + 50,
      );
      if (!moved.length) return target;
      const upstream = moved
        .slice(0, 2)
        .map((c: any) =>
          c.error_count_during > c.error_count_before + 2
            ? `${c.service} ${c.error_count_before}→${c.error_count_during} errors`
            : `${c.service} p99 ${fmt(c.p99_latency_ms_before)}→${fmt(c.p99_latency_ms_during)}ms`,
        )
        .join(", ");
      return `${target} · upstream: ${upstream}`;
    }
    case "alert_fired":
      return `${b.alert_name ?? "alert"} fired in ${b.time_to_detect_s ?? "?"}s${b.matched_expected_alert ? " (as expected)" : ""}`;
    case "alert_missed":
      return b.expected_alert_name
        ? `expected "${b.expected_alert_name}" to fire — nothing did. This is a blind spot.`
        : "nothing in your monitoring noticed. This is a blind spot.";
    case "remediation_applied":
      return `${b.detail ?? "applied"}`;
    default:
      return compact(body);
  }
}

function fmt(n: unknown): string {
  const v = Number(n);
  return Number.isFinite(v) ? v.toFixed(0) : "?";
}
function pct(n: unknown): string {
  const v = Number(n);
  return Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : "?";
}
function compact(body: Record<string, unknown>): string {
  const parts = Object.entries(body)
    .filter(([, v]) => v !== null && typeof v !== "object")
    .slice(0, 4)
    .map(([k, v]) => `${k}: ${v}`);
  return parts.join(" · ") || "—";
}
