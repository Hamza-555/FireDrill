// Chaos action: network-partition — detach the container from its Docker
// networks for the window, then reattach it.
//
// The universal "this dependency became unreachable" fault. The process keeps
// running and holding state (unlike kill-restart, which restarts it clean), so
// this reproduces the split-brain case: the service believes it is healthy, its
// callers cannot reach it, and nothing in the service's own telemetry says so —
// because its exporter cannot reach the collector either. Everything visible
// lands on the callers.
//
// THE TRAP, and why reconnect captures EndpointConfig: a compose network gives
// each container DNS aliases. Reconnecting without them leaves the container on
// the network but unresolvable by name, so every caller keeps failing after the
// experiment "reverted" — a silent, permanent break in the target system that
// looks like a FireDrill bug days later. Capture the aliases, restore them.
import { getDocker, resolveDemoContainer } from "../lib/docker";
import type { ActionResult } from "./types";

interface Attachment {
  network: string;
  aliases: string[];
}

export async function networkPartition(target: string): Promise<ActionResult> {
  const container = await resolveDemoContainer(target);
  const docker = getDocker();

  const info = await container.handle.inspect();
  const attachments: Attachment[] = Object.entries(
    info.NetworkSettings?.Networks ?? {},
  ).map(([network, cfg]) => ({
    network,
    // Docker echoes the service name back twice (alias + DNSName); dedupe so
    // the restored endpoint matches the original rather than accumulating.
    aliases: [...new Set((cfg as { Aliases?: string[] }).Aliases ?? [])],
  }));

  if (!attachments.length) {
    throw new Error(
      `cannot partition "${container.name}" — it is not attached to any network`,
    );
  }

  for (const a of attachments) {
    await docker.getNetwork(a.network).disconnect({ Container: container.id });
  }

  return {
    target: container.name,
    detail:
      `detached ${container.name} from ${attachments.map((a) => a.network).join(", ")} ` +
      `— unreachable, and its own telemetry stops too`,
    revert: async () => {
      for (const a of attachments) {
        await docker
          .getNetwork(a.network)
          .connect({
            Container: container.id,
            EndpointConfig: { Aliases: a.aliases },
          })
          // Already-connected is a 403; a network that vanished is a 404.
          // Neither is worth failing the revert over.
          .catch(() => {});
      }
    },
  };
}
