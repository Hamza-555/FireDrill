// Chaos action pause: freeze the container's processes through the freezer
// cgroup for the window, then thaw them.
//
// The "dependency hang" fault, and the one that makes timeout coverage testable
// on any service, since it needs nothing from the application while the flagd
// slowdown flags exist for only a few services. The container stays up and keeps
// its TCP connections, so callers do not get a fast connection-refused. They
// block until their own timeout fires.
//
// In telemetry: the target emits nothing while frozen, because its exporter is
// frozen too. The signal lands on callers as climbing p99 and, once their
// deadlines expire, error spans.
import { resolveDemoContainer } from "../lib/docker";
import type { ActionResult } from "./types";

export async function pause(target: string): Promise<ActionResult> {
  const container = await resolveDemoContainer(target);

  const info = await container.handle.inspect();
  if (!info.State.Running) {
    throw new Error(
      `cannot pause "${container.name}", it is not running (state: ${info.State.Status})`,
    );
  }

  await container.handle.pause();

  return {
    target: container.name,
    detail: `froze ${container.name}, callers hang until their own timeouts fire`,
    revert: async () => {
      // Already-unpaused is a 409; a container that died some other way is a
      // 404. Neither should turn a finished experiment into a failed revert.
      await container.handle.unpause().catch(() => {});
    },
  };
}
