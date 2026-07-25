// Single HTTP entry point for ALL n8n access, mirroring packages/signoz.
//
// n8n is FireDrill's SECOND write target, and it exists for one reason: there
// is a class of observability failure that no SigNoz rule can catch, because
// SigNoz rules evaluate over ingested data and the failure IS the ingestion
// stopping. Measured against this install — a span-volume rule with operator
// "<" stayed inactive through a 3.5-minute total collector outage, with and
// without alertOnAbsent, because the query returns no series rather than a low
// value. The only honest fix for that is a watchdog living OUTSIDE the
// telemetry pipeline, and n8n is exactly that: a scheduler that does not
// depend on the thing that died.
//
// The API key is created in the n8n UI: Settings > n8n API > Create an API key.

export class N8nError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "N8nError";
  }
}

/** Absolute, scheme-normalized n8n origin. */
export function n8nBaseUrl(): string {
  const raw = process.env.N8N_URL?.trim() || "http://localhost:5678";
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  return withScheme.replace(/\/+$/, "");
}

function apiKey(): string {
  const key = process.env.N8N_API_KEY;
  if (!key) {
    throw new Error(
      "N8N_API_KEY is not set — create one in the n8n UI under " +
        "Settings > n8n API, then add it to .env.",
    );
  }
  return key;
}

/** Is n8n configured at all? Watchdog features degrade rather than crash. */
export function n8nConfigured(): boolean {
  return Boolean(process.env.N8N_API_KEY);
}

export async function n8nFetch<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(`${n8nBaseUrl()}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      "X-N8N-API-KEY": apiKey(),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new N8nError(
      `n8n ${init.method ?? "GET"} ${path} failed: ${res.status}`,
      res.status,
      text.slice(0, 500),
    );
  }
  // DELETE and activate/deactivate can return an empty body.
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new N8nError(
      `n8n ${path} returned non-JSON: ${text.slice(0, 120)}`,
      res.status,
      text.slice(0, 500),
    );
  }
}
