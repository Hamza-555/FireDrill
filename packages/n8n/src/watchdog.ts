// The dead-man's switch: an n8n workflow that watches SigNoz from outside it.
//
// WHY THIS EXISTS, precisely. FireDrill's collector-outage drill takes the
// OpenTelemetry collector down. Every service keeps serving users perfectly
// and all telemetry stops at once, so no application alert can fire — there is
// nothing left to count. The obvious fix, an ingestion-volume rule in SigNoz,
// does not work either: measured on this install, a `count() < N` rule stayed
// inactive through a 3.5-minute total outage, with and without SigNoz's
// alertOnAbsent, because when volume reaches zero the query returns NO SERIES
// rather than a low value and a threshold rule has nothing to compare.
// SigNoz's own otelcol_receiver_accepted_spans has matching gaps, since it
// ships through the collector that died.
//
// Nothing inside a monitoring system can witness that monitoring system
// failing. The fix has to live outside it — which is what this is. n8n runs on
// its own schedule, asks SigNoz "have any spans arrived recently?", and fails
// loudly when the answer is no. Absence of an answer is also a failure, which
// is correct: a watchdog that cannot reach the thing it watches has found
// something worth waking someone for.
import { n8nBaseUrl, n8nFetch } from "./client";

export interface WatchdogSpec {
  /** Workflow name. Idempotency key — same name, same watchdog. */
  name: string;
  /** How far back each check looks, in minutes. */
  lookbackMinutes: number;
  /** Minimum spans expected in that window before we call it a blackout. */
  minSpans: number;
  /** How often to check, in minutes. */
  everyMinutes: number;
  /** Shown in the failure message and in the n8n UI. */
  description: string;
}

// Detection latency is lookback + interval, and the lookback dominates: a
// window that still contains pre-outage spans reports healthy, so a 2-minute
// lookback simply cannot notice a 2-minute blackout — by the time the window
// is clear of good data the outage is over. One minute is the useful floor
// here: normal traffic puts thousands of spans in a 60s window against a floor
// of 1, so there is enormous headroom before ingest lag could cause a false
// positive, and a blackout is caught within about two minutes.
export const DEFAULT_WATCHDOG: WatchdogSpec = {
  name: "FireDrill — telemetry dead-man's switch",
  lookbackMinutes: 1,
  minSpans: 1,
  everyMinutes: 1,
  description:
    "Fails when SigNoz has received no spans recently. Created by FireDrill, which proved no SigNoz rule can detect its own ingestion stopping.",
};

/**
 * Where SigNoz lives *from inside the n8n container*.
 *
 * SIGNOZ_URL is written from FireDrill's point of view, and it is usually
 * http://localhost:8080. Inside a container, localhost is that container — the
 * watchdog would poll n8n itself and cheerfully report that everything is
 * fine, which is the worst possible failure for a dead-man's switch. So
 * loopback is rewritten to the host gateway. N8N_SIGNOZ_URL overrides for any
 * other topology (n8n on the same Docker network as SigNoz, a remote install).
 */
export function signozUrlForN8n(): string {
  const override = process.env.N8N_SIGNOZ_URL?.trim();
  if (override) return override.replace(/\/+$/, "");

  const raw = process.env.SIGNOZ_URL?.trim();
  if (!raw) throw new Error("SIGNOZ_URL is not set");
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withScheme
    .replace(/\/+$/, "")
    .replace(/\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(?=[:/]|$)/, "//host.docker.internal");
}

// ── Credential ────────────────────────────────────────────────────
//
// The SigNoz key goes into an n8n credential rather than into the workflow's
// header parameters. Both are stored on the same machine, but a workflow
// definition is readable in plain text through the API that any n8n token can
// call, and writing an admin-scoped key there — in a product whose entire
// subject is monitoring hygiene — is not a thing to do casually.
const CREDENTIAL_NAME = "FireDrill — SigNoz API key";

interface CredentialRef {
  id: string;
  name: string;
}

async function ensureSigNozCredential(): Promise<CredentialRef> {
  const key = process.env.SIGNOZ_API_KEY;
  if (!key) throw new Error("SIGNOZ_API_KEY is not set");

  // n8n's public API has no "list credentials" endpoint, so we cannot check
  // for an existing one — creating a duplicate is harmless (the workflow
  // references the one we just made) and far better than failing.
  const created = await n8nFetch<{ id?: string; name?: string }>(
    "/api/v1/credentials",
    {
      method: "POST",
      body: {
        name: CREDENTIAL_NAME,
        type: "httpHeaderAuth",
        data: { name: "SIGNOZ-API-KEY", value: key },
      },
    },
  );
  if (!created?.id) throw new Error("n8n did not return a credential id");
  return { id: String(created.id), name: created.name ?? CREDENTIAL_NAME };
}

// ── Workflow ──────────────────────────────────────────────────────

function buildNodes(spec: WatchdogSpec, credential: CredentialRef) {
  const lookbackMs = spec.lookbackMinutes * 60_000;

  // The query is the same shape as packages/signoz/query-builder.ts's trace
  // query with the service filter dropped: total span count over a window.
  const queryBody =
    `={{ JSON.stringify({ start: Date.now() - ${lookbackMs}, end: Date.now(), ` +
    `requestType: 'scalar', compositeQuery: { queries: [{ type: 'builder_query', ` +
    `spec: { name: 'A', signal: 'traces', stepInterval: 60, ` +
    `aggregations: [{ expression: 'count()' }] } }] } }) }}`;

  // A thrown error fails the execution, which is the signal FireDrill reads
  // back — and which n8n surfaces in its own UI as a failed run.
  const verdict = `
const res = $input.first().json;
const rows = res?.data?.data?.results?.[0]?.data ?? [];
const spans = Number(rows?.[0]?.[0] ?? 0);
const floor = ${spec.minSpans};

if (!Number.isFinite(spans) || spans < floor) {
  throw new Error(
    'TELEMETRY BLACKOUT — SigNoz has received ' + spans +
    ' spans in the last ${spec.lookbackMinutes} minute(s) (expected at least ' + floor + ').' +
    ' Either the collector is down or nothing is reporting. No alert inside SigNoz' +
    ' can tell you this, which is why this watchdog runs outside it.'
  );
}

return [{ json: { spans, floor, healthy: true, checked_at: new Date().toISOString() } }];
`.trim();

  return [
    {
      id: "trigger",
      name: "Every minute",
      type: "n8n-nodes-base.scheduleTrigger",
      typeVersion: 1.2,
      position: [0, 0],
      parameters: {
        rule: {
          interval: [{ field: "minutes", minutesInterval: spec.everyMinutes }],
        },
      },
    },
    {
      id: "query",
      name: "Ask SigNoz for recent spans",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [220, 0],
      parameters: {
        method: "POST",
        url: `${signozUrlForN8n()}/api/v5/query_range`,
        authentication: "genericCredentialType",
        genericAuthType: "httpHeaderAuth",
        sendBody: true,
        specifyBody: "json",
        jsonBody: queryBody,
        options: { timeout: 10000 },
      },
      credentials: {
        httpHeaderAuth: { id: credential.id, name: credential.name },
      },
    },
    {
      id: "verdict",
      name: "Blackout?",
      type: "n8n-nodes-base.code",
      typeVersion: 2,
      position: [440, 0],
      parameters: { jsCode: verdict },
    },
  ];
}

const CONNECTIONS = {
  "Every minute": {
    main: [[{ node: "Ask SigNoz for recent spans", type: "main", index: 0 }]],
  },
  "Ask SigNoz for recent spans": {
    main: [[{ node: "Blackout?", type: "main", index: 0 }]],
  },
};

export interface CreatedWatchdog {
  id: string;
  name: string;
  url: string;
  active: boolean;
  /** True when a workflow with this name already existed and was reused. */
  alreadyExisted: boolean;
}

interface WorkflowSummary {
  id?: string | number;
  name?: string;
  active?: boolean;
}

async function findByName(name: string): Promise<WorkflowSummary | null> {
  const res = await n8nFetch<{ data?: WorkflowSummary[] }>(
    "/api/v1/workflows?limit=250",
  ).catch(() => null);
  return (res?.data ?? []).find((w) => w.name === name) ?? null;
}

/**
 * Create the watchdog in n8n and switch it on.
 *
 * Idempotent by name, for the same reason createAlertRule is: approving the
 * same remediation twice, or running the demo twice, should not leave a pile
 * of identical workflows behind.
 */
export async function createWatchdog(
  spec: WatchdogSpec = DEFAULT_WATCHDOG,
): Promise<CreatedWatchdog> {
  const existing = await findByName(spec.name);
  if (existing?.id) {
    const id = String(existing.id);
    // It may exist but be switched off — an inactive watchdog is not a
    // watchdog, so make sure it is running before reporting success.
    const active = existing.active ? true : await activate(id);
    return { id, name: spec.name, url: workflowUrl(id), active, alreadyExisted: true };
  }

  const credential = await ensureSigNozCredential();

  const created = await n8nFetch<{ id?: string | number }>("/api/v1/workflows", {
    method: "POST",
    body: {
      name: spec.name,
      nodes: buildNodes(spec, credential),
      connections: CONNECTIONS,
      settings: { executionOrder: "v1" },
    },
  });

  const id = String(created?.id ?? "");
  if (!id) throw new Error("n8n did not return a workflow id");

  return {
    id,
    name: spec.name,
    url: workflowUrl(id),
    active: await activate(id),
    alreadyExisted: false,
  };
}

async function activate(id: string): Promise<boolean> {
  try {
    await n8nFetch(`/api/v1/workflows/${id}/activate`, { method: "POST" });
    return true;
  } catch (err) {
    console.error(`n8n: could not activate workflow ${id}:`, err);
    return false;
  }
}

export function workflowUrl(id: string): string {
  return `${n8nBaseUrl()}/workflow/${id}`;
}

export async function deleteWatchdog(id: string): Promise<void> {
  await n8nFetch(`/api/v1/workflows/${id}`, { method: "DELETE" });
}

// ── Reading back: did it fire? ────────────────────────────────────

export interface WatchdogFiring {
  id: string;
  startedAt: number;
  message: string | null;
}

interface RawExecution {
  id?: string | number;
  startedAt?: string;
  stoppedAt?: string;
  status?: string;
  workflowId?: string | number;
}

/**
 * Failed executions of a watchdog since `sinceMs`.
 *
 * A failed execution IS the alert: the Code node throws on a blackout, and the
 * HTTP node throws when SigNoz cannot be reached at all. Both mean "your
 * observability is not currently working", which is the only thing this
 * watchdog is asked to decide.
 */
export async function watchdogFirings(
  workflowId: string,
  sinceMs: number,
): Promise<WatchdogFiring[]> {
  const res = await n8nFetch<{ data?: RawExecution[] }>(
    `/api/v1/executions?workflowId=${encodeURIComponent(workflowId)}&status=error&limit=100`,
  );
  return (res?.data ?? [])
    .map((e) => ({
      id: String(e.id ?? ""),
      startedAt: e.startedAt ? Date.parse(e.startedAt) : 0,
      message: null,
    }))
    .filter((e) => Number.isFinite(e.startedAt) && e.startedAt >= sinceMs)
    .sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * Names of every workflow currently in n8n.
 *
 * Used by 06-remediate to avoid proposing a watchdog that already exists. It
 * lists ALL workflows rather than only FireDrill's, deliberately: if the team
 * already runs their own heartbeat under some name, proposing a duplicate of
 * it is just as useless as duplicating one of ours.
 */
export async function listWatchdogNames(): Promise<string[]> {
  const res = await n8nFetch<{ data?: WorkflowSummary[] }>(
    "/api/v1/workflows?limit=250",
  );
  return (res?.data ?? []).map((w) => w.name ?? "").filter(Boolean);
}

/** Is this watchdog present and switched on? */
export async function watchdogStatus(
  name: string = DEFAULT_WATCHDOG.name,
): Promise<{ id: string; active: boolean } | null> {
  const found = await findByName(name);
  if (!found?.id) return null;
  return { id: String(found.id), active: Boolean(found.active) };
}
