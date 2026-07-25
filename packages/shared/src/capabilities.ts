import { z } from "zod";

// What the target system can actually take right now, as reported by the
// runner's GET /capabilities.
//
// This is the single source of truth for "which services can take which fault".
// Nothing in the codebase may restate it as a literal list: every hardcoded
// service array we have written so far has drifted from reality and produced
// experiments that were planned confidently and then failed at injection.
export const Capabilities = z.object({
  /** Running, permitted compose services (harness containers already removed). */
  containers: z.array(z.string()),
  /** Running but refused as targets, because they ARE the harness. */
  denied: z.array(z.string()).default([]),
  /** Services with a demo feature flag backing each app-level action. */
  flags: z.object({
    errors: z.array(z.string()).default([]),
    latency: z.array(z.string()).default([]),
  }),
  /** Every flag defined in the demo's flag file (diagnostic only). */
  flagsPresent: z.array(z.string()).default([]),
  project: z.string().default("demo"),
});
export type Capabilities = z.infer<typeof Capabilities>;

// Trace service name -> container name, for the few that differ.
//
// Recon learns names from traces; the runner acts on containers. Where those
// disagree, a target resolved from one side is unfindable by the other. Kept
// here so both sides read the same map — the runner imports it rather than
// keeping its own copy.
export const SERVICE_ALIASES: Record<string, string> = {
  "frontend-web": "frontend",
};

/** The container behind a service name (identity when there is no alias). */
export function containerFor(service: string): string {
  return SERVICE_ALIASES[service] ?? service;
}

/** Every name a container may be known by, for matching against either side. */
export function namesFor(service: string): string[] {
  const container = containerFor(service);
  const aliases = Object.entries(SERVICE_ALIASES)
    .filter(([, c]) => c === container)
    .map(([s]) => s);
  return [...new Set([service, container, ...aliases])];
}

/**
 * Narrow live capability to services recon actually discovered, and rename
 * everything to the DISCOVERED name.
 *
 * Two problems solved in one place, so nothing downstream has to think about
 * either. First, Docker and traces disagree on names ("frontend" vs
 * "frontend-web"), and an experiment must be stored against a real services row
 * — so the discovered name has to win. Second, the runner can see containers
 * recon has never heard of (valkey-cart, astronomy-db emit no traces of their
 * own): they are genuinely breakable, but there is no service row to hang an
 * experiment on and no telemetry to measure the target side with, so they are
 * not offered until recon knows them.
 *
 * Do this once at the boundary; every library function then takes plain
 * Capabilities and needs no second list.
 */
export function scopeToDiscovered(
  caps: Capabilities,
  discovered: string[],
): Capabilities {
  // Several discovered names can collapse onto one container — the demo emits
  // both "frontend" and "frontend-web" for the container named "frontend". Take
  // the exact match when there is one, so the mapping is deterministic instead
  // of depending on the order the service rows came back in.
  const byContainer = new Map<string, string>();
  for (const name of discovered) {
    const container = containerFor(name);
    const existing = byContainer.get(container);
    if (existing === container) continue; // already an exact match; keep it
    byContainer.set(container, name);
  }

  const rename = (names: string[]): string[] => [
    ...new Set(
      names
        .map((n) => byContainer.get(containerFor(n)))
        .filter((n): n is string => Boolean(n)),
    ),
  ];

  return {
    ...caps,
    containers: rename(caps.containers),
    flags: {
      errors: rename(caps.flags.errors),
      latency: rename(caps.flags.latency),
    },
  };
}
