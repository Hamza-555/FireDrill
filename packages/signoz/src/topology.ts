// Service dependency graph from SigNoz.
//
// Uses the dedicated service-map endpoint (POST /api/v1/dependency_graph) —
// the same one the SigNoz UI's Service Map view calls. This is NOT a Query
// Builder query, so the three-typed-queries timebox in query-builder.ts is
// untouched.
//
// Validated live against SigNoz Cloud: timestamps must be NANOSECOND epoch
// strings. Second-precision strings are accepted (200) but silently match
// nothing and return [] — an easy trap. BigInt below avoids float precision
// loss on the ms→ns multiply.
import { signozFetch } from "./client";

export interface ServiceMapEdge {
  parent: string;
  child: string;
  callCount: number;
  errorRate: number;
  p99LatencyMs: number;
}

interface RawEdge {
  parent?: string;
  child?: string;
  callCount?: number;
  errorRate?: number;
  p99?: number; // nanoseconds
}

export async function queryServiceMap(win: {
  startMs: number;
  endMs: number;
}): Promise<ServiceMapEdge[]> {
  const raw = await signozFetch<RawEdge[]>("/api/v1/dependency_graph", {
    method: "POST",
    body: {
      start: (BigInt(win.startMs) * 1_000_000n).toString(),
      end: (BigInt(win.endMs) * 1_000_000n).toString(),
      tags: [],
    },
  });

  return (Array.isArray(raw) ? raw : [])
    .filter((e) => e.parent && e.child)
    .map((e) => ({
      parent: e.parent!,
      child: e.child!,
      callCount: e.callCount ?? 0,
      errorRate: e.errorRate ?? 0,
      p99LatencyMs: (e.p99 ?? 0) / 1_000_000,
    }));
}
