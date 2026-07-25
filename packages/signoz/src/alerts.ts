// SigNoz alerts — READ + WRITE.
//
// The write path (createAlertRule) is the 06-remediate differentiator: the
// agent closes an observability gap by creating the alert that was missing.
//
// Endpoints + payload shape validated live against SigNoz Cloud:
//   GET    /api/v1/rules     -> { status, data: { rules: [...] } }
//   GET    /api/v1/alerts    -> { status, data: [ ...alertmanager-style... ] }
//   POST   /api/v1/rules     -> creates a rule (200, returns data.id)
//   DELETE /api/v1/rules/:id -> removes it
//   GET/POST /api/v1/channels -> notification channels
// Key facts learned by probing: the alert condition uses the SAME v5 builder
// spec as query_range (compositeQuery.queries[].spec), the comparison op is a
// numeric-string code ("1"=above, "2"=below), trace-duration targets are in
// NANOSECONDS, and creating a rule requires at least one notification channel
// to exist and be referenced via preferredChannels.
import { signozFetch } from "./client";
import type { CreateAlertPayload } from "@firedrill/shared";

export interface AlertRule {
  id: string;
  name: string;
  disabled: boolean;
  state: string | null;
}

interface RawRule {
  id?: string | number;
  alert?: string;
  state?: string;
  disabled?: boolean;
}

export async function listAlertRules(): Promise<AlertRule[]> {
  const res = await signozFetch<{ data?: { rules?: RawRule[] } }>(
    "/api/v1/rules",
  );
  return (res.data?.rules ?? []).map((r) => ({
    id: String(r.id ?? ""),
    name: r.alert ?? "",
    disabled: r.disabled ?? false,
    state: r.state ?? null,
  }));
}

export interface ActiveAlert {
  name: string;
  state: string;
  activeAtMs: number | null;
  labels: Record<string, string>;
}

interface RawActiveAlert {
  labels?: Record<string, string>;
  state?: string;
  status?: { state?: string };
  activeAt?: string;
  startsAt?: string;
}

// Currently-firing alerts. Poll this across an observation window to catch an
// alert transitioning to firing and read its start time (for time-to-detect).
export async function listActiveAlerts(): Promise<ActiveAlert[]> {
  const res = await signozFetch<{ data?: RawActiveAlert[] }>("/api/v1/alerts");
  return (res.data ?? []).map((a) => {
    const when = a.activeAt ?? a.startsAt ?? null;
    return {
      name: a.labels?.alertname ?? "",
      state: a.state ?? a.status?.state ?? "",
      activeAtMs: when ? Date.parse(when) : null,
      labels: a.labels ?? {},
    };
  });
}

// ── WRITE path ────────────────────────────────────────────────────

const DEFAULT_CHANNEL = "firedrill-sink";

// SigNoz refuses to create a rule unless a notification channel exists. We
// don't need real delivery — the firing state is visible via /api/v1/alerts
// regardless — so we ensure a webhook channel pointed at a non-routable local
// address (nothing actually leaves the machine). Idempotent.
export async function ensureNotificationChannel(
  name = DEFAULT_CHANNEL,
): Promise<void> {
  const res = await signozFetch<{ data?: Array<{ name?: string }> }>(
    "/api/v1/channels",
  );
  if ((res.data ?? []).some((c) => c.name === name)) return;
  await signozFetch("/api/v1/channels", {
    method: "POST",
    body: {
      name,
      webhook_configs: [
        { send_resolved: false, url: "http://127.0.0.1:9/firedrill-hook" },
      ],
    },
  });
}

// SigNoz compare-op codes (probed): 1 = above, 2 = below. It has no distinct
// >=/<=, so the inclusive variants fold onto the same direction.
function opCode(op: CreateAlertPayload["operator"]): "1" | "2" {
  return op === ">" || op === ">=" ? "1" : "2";
}

// Map the provider-agnostic payload onto a SigNoz builder spec + target. Trace
// latency thresholds arrive in ms and must be sent in ns.
function buildQuery(payload: CreateAlertPayload): {
  alertType: string;
  spec: Record<string, unknown>;
  target: number;
} {
  const svc = payload.service_name;
  switch (payload.metric) {
    case "p99_latency_ms":
      return {
        alertType: "TRACES_BASED_ALERT",
        spec: {
          name: "A",
          signal: "traces",
          stepInterval: 60,
          disabled: false,
          aggregations: [{ expression: "p99(durationNano)" }],
          filter: { expression: `serviceName = '${svc}'` },
        },
        target: payload.threshold * 1_000_000, // ms -> ns
      };
    case "error_count":
      // Error SPANS, not error logs. hasError is set by every OTel SDK when a
      // span fails, so this works for any instrumented service regardless of
      // its logging practices — some services log failures at WARN, which the
      // logs-based alert below can never see. Same signal 04-observe measures.
      //
      // NOTE: the error condition must live in the FILTER, not a countIf()
      // aggregation. POST /api/v1/rules happily STORES countIf(hasError=true),
      // but the rule evaluation engine rejects it ("Invalid function: countif")
      // and the rule silently never fires — verified live. count() + filter is
      // accepted by both query_range and the evaluator.
      return {
        alertType: "TRACES_BASED_ALERT",
        spec: {
          name: "A",
          signal: "traces",
          stepInterval: 60,
          disabled: false,
          aggregations: [{ expression: "count()" }],
          filter: { expression: `serviceName = '${svc}' AND hasError = true` },
        },
        target: payload.threshold,
      };
    case "error_log_count":
      return {
        alertType: "LOGS_BASED_ALERT",
        spec: {
          name: "A",
          signal: "logs",
          stepInterval: 60,
          disabled: false,
          aggregations: [{ expression: "count()" }],
          filter: {
            expression: `service.name = '${svc}' AND severity_text IN ('ERROR', 'FATAL')`,
          },
        },
        target: payload.threshold,
      };
    case "span_count":
      // Telemetry VOLUME, paired with operator "<" — the only alert shape that
      // can catch the pipeline itself failing.
      //
      // Every other rule here counts something going wrong. When the collector
      // dies there is nothing left to count: error counts are zero, latency has
      // no samples, and every count-above rule in the account stays silent
      // forever while the dashboards read green. A count-BELOW rule on
      // ingestion volume is what notices being blind.
      //
      // service_name "*" (or empty) means pipeline-wide rather than one
      // service, which is what this alert is usually about — the filter key is
      // omitted entirely rather than sent empty, which SigNoz rejects.
      return {
        alertType: "TRACES_BASED_ALERT",
        spec: {
          name: "A",
          signal: "traces",
          stepInterval: 60,
          disabled: false,
          aggregations: [{ expression: "count()" }],
          ...(svc && svc !== "*"
            ? { filter: { expression: `serviceName = '${svc}'` } }
            : {}),
        },
        target: payload.threshold,
      };
    default:
      // error_rate needs a two-query ratio formula; add when 06 requires it.
      throw new Error(
        `createAlertRule: metric "${payload.metric}" not supported yet`,
      );
  }
}

export interface CreatedAlert {
  id: string;
  name: string;
  /** True when a rule with this name already existed and no new rule was made. */
  alreadyExisted?: boolean;
}

export async function createAlertRule(
  payload: CreateAlertPayload,
  channel = DEFAULT_CHANNEL,
): Promise<CreatedAlert> {
  // Idempotent by name: SigNoz happily creates rules with duplicate names, and
  // re-applying a remediation (or two drills proposing the same fix) piled up
  // identical rules in practice. Same name = same intent — return the existing
  // rule instead of minting a twin.
  const existing = (await listAlertRules().catch(() => [])).find(
    (r) => r.name === payload.alert_name,
  );
  if (existing) {
    return { id: existing.id, name: existing.name, alreadyExisted: true };
  }

  await ensureNotificationChannel(channel);
  const { alertType, spec, target } = buildQuery(payload);

  // evalWindow/frequency use Go duration strings ("5m0s").
  const evalWindow = `${Math.round(payload.eval_window_s / 60)}m0s`;

  const rule = {
    alert: payload.alert_name,
    alertType,
    ruleType: "threshold_rule",
    evalWindow,
    frequency: "1m0s",
    preferredChannels: [channel],
    condition: {
      compositeQuery: {
        queryType: "builder",
        panelType: "graph",
        queries: [{ type: "builder_query", spec }],
      },
      op: opCode(payload.operator),
      target,
      matchType: "1", // at least once in the window
      selectedQueryName: "A",
    },
    labels: { severity: "warning", firedrill: "true" },
    annotations: { description: payload.description, summary: payload.alert_name },
  };

  const res = await signozFetch<{ data?: { id?: string | number } }>(
    "/api/v1/rules",
    { method: "POST", body: rule },
  );
  return { id: String(res.data?.id ?? ""), name: payload.alert_name };
}

export async function deleteAlertRule(id: string): Promise<void> {
  await signozFetch(`/api/v1/rules/${id}`, { method: "DELETE" });
}
