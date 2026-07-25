// What chaos is possible against the target system RIGHT NOW.
//
// This exists to kill a class of bug rather than a specific one. The library
// used to carry hardcoded `supported_services` lists that had to be kept in
// sync by hand with the runner's flag maps and with whatever the demo happened
// to be running. Any drift — a renamed service, a removed flag, a container
// that failed to start — produced experiments that were planned confidently and
// then failed at injection, or worse, silently targeted the wrong thing.
//
// So capability is DERIVED, never declared: containers come from Docker, flag
// support comes from the flag file. Change the demo however you like and the
// planner's options change with it, with no catalog to update.
import { inspectTargetProject, serviceNameOf } from "./docker";
import { flagCapabilities } from "../actions/flagd";

// Containers the runner refuses to disrupt, because breaking them breaks the
// experiment harness itself rather than the system under test:
//   flagd          — hosts the flags; freeze it and a flag-based revert writes
//                    the file but never takes effect, leaving the demo faulted.
//   load-generator — produces the traffic every measurement depends on; stop it
//                    and every service reads as "no impact" for the wrong reason.
//   telemetry-docs — a static docs sidecar; no dependents, no signal, no point.
//
// otel-collector is deliberately NOT here. Taking it down is the single most
// on-point experiment this product can run — it is a total observability
// outage — and refusing to test it would undercut the whole pitch. It is
// flagged as high-blast-radius in the library instead.
const DENYLIST = new Set(["flagd", "load-generator", "telemetry-docs"]);

export interface Capabilities {
  /** Compose service names that are running and permitted as targets. */
  containers: string[];
  /** Present but refused, with the reason — surfaced so the UI can explain. */
  denied: string[];
  /** Services that can take each flag-driven action. */
  flags: { errors: string[]; latency: string[] };
  /** Every flag defined in the demo's flag file (diagnostic). */
  flagsPresent: string[];
  project: string;
}

export async function getCapabilities(): Promise<Capabilities> {
  // The target project is resolved in docker.ts — the same resolution the
  // injection-time allowlist uses, so what we advertise as breakable and what
  // the runner will actually agree to touch cannot disagree.
  const { project, containers } = await inspectTargetProject();
  const names = containers.map(serviceNameOf).filter(Boolean).sort();

  const flags = flagCapabilities();

  return {
    containers: names.filter((n) => !DENYLIST.has(n)),
    denied: names.filter((n) => DENYLIST.has(n)),
    // Only report a flag target that is also actually running, so the planner
    // never picks a service whose container is down.
    flags: {
      errors: flags.errors.filter((s) => names.includes(s)),
      latency: flags.latency.filter((s) => names.includes(s)),
    },
    flagsPresent: flags.flagsPresent,
    project,
  };
}

/** Hard gate applied at injection time, not just at planning time. */
export function assertTargetAllowed(target: string): void {
  if (DENYLIST.has(target)) {
    throw new Error(
      `"${target}" is part of the experiment harness and cannot be a target ` +
        `(disrupting it would break fault injection or the traffic we measure)`,
    );
  }
}
