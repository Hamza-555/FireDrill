// Single HTTP entry point for ALL SigNoz access (CLAUDE.md: no SigNoz calls
// outside packages/signoz). Works against SigNoz Cloud or a self-hosted
// install — only SIGNOZ_URL / SIGNOZ_API_KEY differ.
//
// The API key comes from SigNoz: Settings > Service Accounts > Keys tab.

export class SigNozError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "SigNozError";
  }
}

// Absolute, scheme-normalized SigNoz origin. Shared by the API client and the
// UI-link builder (dashboards.ts) — the API and web UI share one origin.
export function signozBaseUrl(): string {
  const raw = process.env.SIGNOZ_URL?.trim();
  if (!raw) throw new Error("SIGNOZ_URL is not set");
  // Tolerate a bare host ("tenant.in2.signoz.cloud"): fetch() needs an
  // absolute URL, and the parse error it throws otherwise is opaque.
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withScheme.replace(/\/+$/, "");
}

function apiKey(): string {
  const key = process.env.SIGNOZ_API_KEY;
  if (!key) throw new Error("SIGNOZ_API_KEY is not set");
  return key;
}

export async function signozFetch<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(`${signozBaseUrl()}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      "SIGNOZ-API-KEY": apiKey(),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new SigNozError(
      `SigNoz ${init.method ?? "GET"} ${path} failed: ${res.status}`,
      res.status,
      text,
    );
  }
  // Some write endpoints (notably DELETE) return 200/204 with an empty body;
  // res.json() would throw "Unexpected end of JSON input". Parse defensively.
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
