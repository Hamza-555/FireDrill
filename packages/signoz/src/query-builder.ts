// Typed Query Builder v5 payloads.
//
// TIMEBOX RULE (CLAUDE.md): exactly THREE typed queries, one trace, one log,
// one metric. The agent composes these three. Do NOT add a fourth query shape
// or build a general query abstraction; flag it and ask instead.
//
// API: POST {SIGNOZ_URL}/api/v5/query_range
// Field names below were validated against a live SigNoz v0.133.0 instance.
// Trace attributes are camelCase (serviceName, hasError, durationNano). The
// dotted OTel spelling (service.name) is rejected with a 404 "field not found".
import { signozFetch } from "./client";

const QUERY_RANGE = "/api/v5/query_range";

// ── Response shape ────────────────────────────────────────────────
// Verified against live responses. Two things to note, both easy to get wrong:
//  1. results live under data.data.results, the envelope nests `data` twice.
//  2. aggregation aliases are DISCARDED. What you send as `alias: "foo"` comes
//     back as the positional name `__result_0`. Rows arrive as positional
//     arrays, and `columns` maps each position to a name + columnType
//     ("group" for groupBy keys, "aggregation" for aggregations). So we
//     re-attach our own aliases by aggregation index.
interface QueryColumn {
  name: string;
  columnType: "group" | "aggregation" | string;
  aggregationIndex: number;
}

interface QueryRangeResponse {
  data?: {
    type?: string;
    data?: {
      results?: Array<{
        queryName?: string;
        columns?: QueryColumn[];
        data?: unknown[][];
        aggregations?: Array<{
          series?: Array<{ values?: Array<{ value: number }> }>;
        }> | null;
      }>;
    };
  };
}

interface Window {
  startMs: number;
  endMs: number;
}

function envelope(
  spec: Record<string, unknown>,
  win: Window,
  requestType: "time_series" | "scalar" | "raw",
) {
  return {
    start: win.startMs,
    end: win.endMs,
    requestType,
    compositeQuery: {
      queries: [{ type: "builder_query", spec }],
    },
  };
}

// Turn positional rows into objects: group columns keyed by their real name,
// aggregations keyed by the alias WE assigned, matched on aggregationIndex.
function parseScalar(
  res: QueryRangeResponse,
  aggAliases: string[],
): Array<Record<string, unknown>> {
  const result = res.data?.data?.results?.[0];
  const columns = result?.columns ?? [];
  const rows = result?.data ?? [];

  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    columns.forEach((col, i) => {
      const key =
        col.columnType === "aggregation"
          ? (aggAliases[col.aggregationIndex] ?? col.name)
          : col.name;
      out[key] = row[i];
    });
    return out;
  });
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// ── QUERY 1 of 3. TRACES ─────────────────────────────────────────
// Per-service request count, error count, and p99 latency over a window.
// Used by 01-recon (which services exist) and 04-observe (blast impact).
export interface TraceStats {
  service: string;
  requestCount: number;
  errorCount: number;
  errorRate: number;
  p99LatencyMs: number;
  /**
   * The p99 is not a believable latency and nothing should be concluded from
   * it. See MAX_PLAUSIBLE_P99_MS. The raw value is still carried, because
   * quietly substituting a nicer number would be worse than the bug.
   */
  p99Suspect: boolean;
}

/**
 * Above this, a p99 is a broken span rather than a slow one.
 *
 * Chaos produces spans that never close cleanly: kill or freeze a container
 * mid-request and the span's end timestamp can be garbage. Measured on a real
 * drill, recommendation reported a p99 of 8485502273881ms, which is 269 years,
 * and the auditor faithfully wrote a high-severity finding about it, because
 * the prompt tells it to cite only measured numbers. It cited one. The number
 * was junk.
 *
 * One hour is deliberately generous: the slowest real p99 this project has
 * measured is 138686ms, from checkout during a cart failure.
 */
export const MAX_PLAUSIBLE_P99_MS = 3_600_000;

const TRACE_AGGS = ["request_count", "error_count", "p99_duration_nano"];

export async function queryTraceStats(
  win: Window,
  serviceName?: string,
): Promise<TraceStats[]> {
  const spec: Record<string, unknown> = {
    name: "trace_stats",
    signal: "traces",
    stepInterval: 60,
    aggregations: [
      { expression: "count()", alias: TRACE_AGGS[0] },
      { expression: "countIf(hasError = true)", alias: TRACE_AGGS[1] },
      { expression: "p99(durationNano)", alias: TRACE_AGGS[2] },
    ],
    groupBy: [{ name: "serviceName" }],
  };
  if (serviceName) spec.filter = { expression: `serviceName = '${serviceName}'` };

  const res = await signozFetch<QueryRangeResponse>(QUERY_RANGE, {
    method: "POST",
    body: envelope(spec, win, "scalar"),
  });

  return parseScalar(res, TRACE_AGGS).map((row) => {
    const requestCount = num(row.request_count);
    const errorCount = num(row.error_count);
    // SigNoz stores span duration in nanoseconds.
    const p99LatencyMs = num(row.p99_duration_nano) / 1_000_000;
    return {
      service: String(row.serviceName ?? "unknown"),
      requestCount,
      errorCount,
      errorRate: requestCount > 0 ? errorCount / requestCount : 0,
      p99LatencyMs,
      p99Suspect:
        !Number.isFinite(p99LatencyMs) || p99LatencyMs > MAX_PLAUSIBLE_P99_MS,
    };
  });
}

// ── QUERY 2 of 3. LOGS ───────────────────────────────────────────
// Error-severity log count for a service over a window.
// Used by 04-observe: did the failure even produce logs?
//
// Validated against live demo logs: the logs signal filters on `service.name`
// (DOTTED), unlike traces which use camelCase `serviceName`. `serviceName` is
// rejected here with a 400. Do not "align" the two; they genuinely differ.
export async function queryErrorLogCount(
  win: Window,
  serviceName: string,
): Promise<number> {
  const spec = {
    name: "error_log_count",
    signal: "logs",
    stepInterval: 60,
    aggregations: [{ expression: "count()", alias: "log_count" }],
    filter: {
      expression: `service.name = '${serviceName}' AND severity_text IN ('ERROR', 'FATAL')`,
    },
  };

  const res = await signozFetch<QueryRangeResponse>(QUERY_RANGE, {
    method: "POST",
    body: envelope(spec, win, "scalar"),
  });

  return parseScalar(res, ["log_count"]).reduce(
    (sum, row) => sum + num(row.log_count),
    0,
  );
}

// ── QUERY 3 of 3. METRICS ────────────────────────────────────────
// Time series for one named metric, optionally scoped to a service.
// Used by 04-observe for resource-level impact (CPU during cpu-stress, etc.).
//
// Metric aggregations need BOTH timeAggregation (how to collapse points within
// a step) and spaceAggregation (how to combine series across labels). Omitting
// spaceAggregation is a 400.
export interface MetricSeries {
  metricName: string;
  values: number[];
  avg: number;
  max: number;
}

export async function queryMetric(
  win: Window,
  metricName: string,
  serviceName?: string,
): Promise<MetricSeries> {
  const spec: Record<string, unknown> = {
    name: "metric_series",
    signal: "metrics",
    stepInterval: 60,
    aggregations: [
      {
        metricName,
        temporality: "Cumulative",
        timeAggregation: "rate",
        spaceAggregation: "sum",
      },
    ],
  };
  if (serviceName) spec.filter = { expression: `service.name = '${serviceName}'` };

  const res = await signozFetch<QueryRangeResponse>(QUERY_RANGE, {
    method: "POST",
    body: envelope(spec, win, "time_series"),
  });

  const values: number[] = [];
  for (const result of res.data?.data?.results ?? []) {
    for (const agg of result.aggregations ?? []) {
      for (const series of agg.series ?? []) {
        for (const point of series.values ?? []) {
          if (Number.isFinite(point.value)) values.push(point.value);
        }
      }
    }
  }

  return {
    metricName,
    values,
    avg: values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0,
    max: values.length ? Math.max(...values) : 0,
  };
}
