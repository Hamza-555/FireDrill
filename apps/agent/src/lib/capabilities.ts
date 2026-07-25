// Live capability, fetched from the runner and cached for the web app.
//
// The runner is the only component that can answer "what can we actually break
// right now" — it holds the Docker connection and reads the demo's flag file.
// The agent asks it at plan time (authoritative), and snapshots the answer into
// system_capabilities so the web can render the same picture without ever
// talking to the runner.
import {
  Capabilities,
  scopeToDiscovered,
  type Capabilities as CapabilitiesT,
} from "@firedrill/shared";
import { db } from "./db";

function runnerUrl(): string {
  // 127.0.0.1, not localhost — on Windows the latter resolves to IPv6 ::1 first
  // and can miss an IPv4-bound runner.
  return process.env.RUNNER_URL ?? "http://127.0.0.1:4100";
}

/**
 * Ask the runner what is possible right now.
 *
 * Deliberately throws rather than returning a guess. A stale or invented
 * capability list is how the planner ends up designing experiments against
 * services that are stopped, renamed, or were never flag-backed — which then
 * fail at injection, after the run has already been announced on the timeline.
 * If the runner is down there is nothing to run anyway.
 */
export async function fetchCapabilities(): Promise<CapabilitiesT> {
  const url = `${runnerUrl()}/capabilities`;
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `capabilities: runner unreachable at ${url} (${message}) — is it running? ` +
        `\`turbo run dev\` starts it.`,
    );
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (body as { error?: string }).error ?? `HTTP ${res.status}`;
    throw new Error(`capabilities: runner refused (${message})`);
  }
  return Capabilities.parse(body);
}

/** Fetch live capability and cache it for the web app. */
export async function refreshCapabilities(
  orgId: string,
): Promise<CapabilitiesT> {
  const caps = await fetchCapabilities();
  const supabase = db();
  const { error } = await supabase.from("system_capabilities").upsert(
    {
      org_id: orgId,
      payload: caps,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "org_id" },
  );
  // A failed cache write must not fail the run — the caller already has the
  // live answer, and the cache only affects what the web renders.
  if (error) {
    console.warn(`capabilities: could not cache (${error.message})`);
  }
  return caps;
}

/**
 * Live capability, already narrowed to services recon discovered.
 *
 * The form every caller actually wants: entry points that plan, preview, or
 * generate all need capability expressed in the names the rest of the system
 * uses. Doing the scoping here means no caller has to remember to.
 */
export async function discoveredCapabilities(
  orgId: string,
): Promise<CapabilitiesT> {
  const supabase = db();
  const { data, error } = await supabase
    .from("services")
    .select("signoz_service_name")
    .eq("org_id", orgId);
  if (error) {
    throw new Error(`capabilities: load services failed: ${error.message}`);
  }
  const discovered = (data ?? []).map(
    (s: { signoz_service_name: string }) => s.signoz_service_name,
  );
  return scopeToDiscovered(await refreshCapabilities(orgId), discovered);
}
