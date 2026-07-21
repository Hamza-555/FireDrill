// Shared presentation for the experiment timeline: status badges + per-event
// styling. Kept separate so both the list and detail pages agree on colors.

const STATUS_TONE: Record<string, string> = {
  planned: "border-slate-400/40 text-slate-400",
  running: "border-amber-500/40 text-amber-500",
  observing: "border-blue-500/40 text-blue-500",
  auditing: "border-purple-500/40 text-purple-500",
  completed: "border-green-500/40 text-green-500",
  failed: "border-red-500/40 text-red-500",
  aborted: "border-red-500/40 text-red-500",
};

export function StatusBadge({ status }: { status: string }) {
  const tone = STATUS_TONE[status] ?? "border-[--color-border] text-[--color-muted]";
  return (
    <span className={`rounded border px-1.5 py-0.5 text-xs ${tone}`}>
      {status}
    </span>
  );
}

export interface EventMeta {
  label: string;
  icon: string;
  tone: string; // text color class for the icon/dot
}

// One entry per experiment_event_type (migration 0003).
export const EVENT_META: Record<string, EventMeta> = {
  planned: { label: "Planned", icon: "📋", tone: "text-slate-400" },
  injected: { label: "Fault injected", icon: "💥", tone: "text-amber-500" },
  impact_observed: { label: "Impact observed", icon: "📈", tone: "text-blue-500" },
  alert_fired: { label: "Alert fired", icon: "🔔", tone: "text-green-500" },
  alert_missed: { label: "Alert missed", icon: "🚨", tone: "text-red-500" },
  audit: { label: "Audit", icon: "🔎", tone: "text-purple-500" },
  remediation_proposed: { label: "Fix proposed", icon: "🛠️", tone: "text-amber-500" },
  approval: { label: "Approval", icon: "✅", tone: "text-green-500" },
  remediation_applied: { label: "Fix applied", icon: "✔️", tone: "text-green-500" },
  completed: { label: "Completed", icon: "🏁", tone: "text-slate-400" },
};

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
      return `${p99}, ${err}, ${i.error_log_count_during ?? 0} error logs`;
    }
    case "alert_fired":
      return `${b.alert_name ?? "alert"} fired in ${b.time_to_detect_s ?? "?"}s${b.matched_expected_alert ? " (as expected)" : ""}`;
    case "alert_missed":
      return b.expected_alert_name
        ? `no alert fired — expected "${b.expected_alert_name}"`
        : "no alert fired — blind spot";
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
