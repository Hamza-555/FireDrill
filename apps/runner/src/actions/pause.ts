// Chaos action: pause — freeze the container's processes (SIGSTOP, via the
// freezer cgroup) for the window, then thaw them.
//
// This is the universal "dependency hang" fault, and it is the one that makes
// timeout coverage testable on ANY service. The demo's flagd slowdown flags
// only exist for a few services; pause needs nothing from the application at
// all. The container stays up and keeps its TCP connections, so callers do not
// get a fast connection-refused — they block until their own timeout fires,
// which is exactly the failure mode that hurts in production and the one most
// systems have no alert for.
//
// What it looks like in telemetry: the target emits NOTHING while frozen (its
// exporter is frozen too), so its own numbers go quiet. The signal lands on the
// callers as climbing p99 and, once their deadlines expire, error spans.
import { resolveDemoContainer } from "../lib/docker";
import type { ActionResult } from "./types";

export async function pause(target: string): Promise<ActionResult> {
  const container = await resolveDemoContainer(target);

  const info = await container.handle.inspect();
  if (!info.State.Running) {
    throw new Error(
      `cannot pause "${container.name}" — it is not running (state: ${info.State.Status})`,
    );
  }

  await container.handle.pause();

  return {
    target: container.name,
    detail: `froze ${container.name} — callers hang until their own timeouts fire`,
    revert: async () => {
      // Already-unpaused is a 409; a container that died some other way is a
      // 404. Neither should turn a finished experiment into a failed revert.
      await container.handle.unpause().catch(() => {});
    },
  };
}
