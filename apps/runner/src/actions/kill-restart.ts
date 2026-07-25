// Chaos action kill-restart: take the container down for the window, then bring
// it back. In-flight requests fail, the service disappears from traces, and its
// callers start erroring, which is where an outage alert belongs.
//
// Uses stop({t:0}) rather than kill(). Both terminate immediately, but the demo
// runs with `restart: unless-stopped` and an unexpected exit trips that policy:
// Docker revived the container in about two seconds. Measured against payment at
// roughly 5 req/min, that outage caught zero requests, so target and callers
// both showed 0 errors and the drill reported no impact for a service that had
// genuinely been killed. An explicit stop is recorded as operator-initiated,
// which the restart policy honours.
import { resolveDemoContainer } from "../lib/docker";
import type { ActionResult } from "./types";

export async function killRestart(target: string): Promise<ActionResult> {
  const container = await resolveDemoContainer(target);

  // t:0, no graceful period. 304/409 mean it is already stopped; not fatal.
  await container.handle.stop({ t: 0 }).catch(() => {});

  return {
    target: container.name,
    detail: `stopped ${container.name} (no auto-restart) for the window`,
    // Recovery is the restart. The runner schedules this at duration_s, and
    // also runs it on shutdown, so the container cannot be left down.
    revert: async () => {
      await container.handle.start().catch(() => {});
    },
  };
}
