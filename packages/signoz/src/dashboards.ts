// SigNoz dashboards — WRITE path.
//
// The second 06-remediate write differentiator (after create_alert): the agent
// closes an *observability* gap by standing up the dashboard that would have
// made the failure visible. Human-approved, same as alerts.
//
// Endpoints + payload shape validated live against SigNoz Cloud (dashboard
// schema "v5"):
//   GET    /api/v1/dashboards       -> { status, data: [ { id, data:{...} } ] }
//   POST   /api/v1/dashboards       -> creates; returns { data: { id, data } }
//   GET    /api/v1/dashboards/:id   -> full dashboard
//   DELETE /api/v1/dashboards/:id   -> removes it (EMPTY body — client tolerates)
//
// Key facts learned by probing (create a widget, read back what SigNoz stored):
//  - The create body IS the dashboard object at top level (title, description,
//    tags, layout, widgets, variables); SigNoz wraps it under `data` and stamps
//    `version`.
//  - A widget's query is the v5 builder shape:
//      query.builder.queryData[].{ dataSource, queryName:"A", expression:"A",
//        stepInterval, aggregations:[...], filter:{ expression } }
//    SigNoz normalizes the legacy aggregateOperator/reduceTo form INTO this, so
//    we emit the canonical form directly.
//  - Aggregations mirror query-builder.ts exactly: traces/logs use
//    `{ expression }` ("p99(durationNano)", "count()"), metrics use
//    `{ metricName, temporality, timeAggregation, spaceAggregation }`.
//  - Filter field naming differs by signal (as everywhere): traces use
//    `serviceName`, logs/metrics use `service.name`.
import { randomUUID } from "node:crypto";
import { signozFetch, signozBaseUrl } from "./client";
import type { CreateDashboardPayload } from "@firedrill/shared";

type Panel = CreateDashboardPayload["panels"][number];

// Map a (signal, metric) panel onto the v5 builder queryData for one widget.
// `metric` is a friendly token for traces/logs and a real SigNoz metric name
// for the metrics signal.
function panelQueryData(panel: Panel, svc: string): Record<string, unknown> {
  const base = {
    queryName: "A",
    expression: "A",
    disabled: false,
    stepInterval: 60,
  };
  switch (panel.signal) {
    case "traces":
      return {
        ...base,
        dataSource: "traces",
        aggregations: [{ expression: traceExpression(panel.metric) }],
        filter: { expression: `serviceName = '${svc}'` },
      };
    case "logs": {
      // Error-oriented panels get the ERROR/FATAL severity filter; a plain
      // "log count" panel counts everything for the service.
      const errors = /error|fatal|fail/i.test(panel.metric);
      const filter = errors
        ? `service.name = '${svc}' AND severity_text IN ('ERROR', 'FATAL')`
        : `service.name = '${svc}'`;
      return {
        ...base,
        dataSource: "logs",
        aggregations: [{ expression: "count()" }],
        filter: { expression: filter },
      };
    }
    case "metrics":
      return {
        ...base,
        dataSource: "metrics",
        aggregations: [
          {
            metricName: panel.metric,
            temporality: "Cumulative",
            timeAggregation: "rate",
            spaceAggregation: "sum",
          },
        ],
        filter: { expression: `service.name = '${svc}'` },
      };
  }
}

// Friendly trace-metric tokens -> SigNoz aggregation expressions. Anything
// unrecognized falls back to request throughput.
function traceExpression(metric: string): string {
  const m = metric.toLowerCase();
  if (m.includes("p99")) return "p99(durationNano)";
  if (m.includes("p95")) return "p95(durationNano)";
  if (m.includes("p50") || m.includes("median")) return "p50(durationNano)";
  if (m.includes("latency") || m.includes("duration")) return "p99(durationNano)";
  if (m.includes("error")) return "countIf(hasError = true)";
  return "count()"; // request_count / throughput / unknown
}

function toWidget(panel: Panel, svc: string) {
  return {
    id: randomUUID(),
    title: panel.title,
    description: "",
    panelTypes: "graph",
    query: {
      queryType: "builder",
      builder: {
        queryData: [panelQueryData(panel, svc)],
        queryFormulas: [],
      },
    },
  };
}

export interface CreatedDashboard {
  id: string;
  title: string;
  url: string;
}

export async function createDashboard(
  payload: CreateDashboardPayload,
): Promise<CreatedDashboard> {
  const svc = payload.service_name;
  const widgets = payload.panels.map((p) => toWidget(p, svc));

  // Two-column grid, 6×6 cells each.
  const layout = widgets.map((w, i) => ({
    i: w.id,
    x: (i % 2) * 6,
    y: Math.floor(i / 2) * 6,
    w: 6,
    h: 6,
  }));

  const body = {
    title: payload.dashboard_title,
    description: payload.description,
    tags: ["firedrill"],
    layout,
    widgets,
    variables: {},
  };

  const res = await signozFetch<{ data?: { id?: string } }>(
    "/api/v1/dashboards",
    { method: "POST", body },
  );
  const id = String(res.data?.id ?? "");
  return {
    id,
    title: payload.dashboard_title,
    url: `${signozBaseUrl()}/dashboard/${id}`,
  };
}

export async function deleteDashboard(id: string): Promise<void> {
  // DELETE returns an empty body; signozFetch tolerates it.
  await signozFetch(`/api/v1/dashboards/${id}`, { method: "DELETE" });
}
