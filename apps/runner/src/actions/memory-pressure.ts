// Chaos action: memory-pressure — shrink the container's memory limit so the
// workload runs against a ceiling, then restore it.
//
// Like cpu-stress, this induces the *symptom* without needing a stress binary
// inside a distroless image: the process starts fighting for memory, GC pauses
// lengthen, allocation slows, and if the limit bites hard enough the kernel
// OOM-kills it — which is a genuine availability event the restart policy then
// papers over. That "it recovered before anyone noticed" pattern is precisely
// the blind spot worth auditing.
//
// Reverting restores the ORIGINAL limits verbatim. That matters: Docker derives
// swap from memory when swap is unset, so a naive restore silently changes the
// container's swap ceiling.
import { resolveDemoContainer } from "../lib/docker";
import type { ActionResult } from "./types";

// Docker refuses limits under 6MB; stay clear of the boundary.
const MIN_BYTES = 16 * 1024 * 1024;
// Containers with no compose limit inspect as 0 (unlimited). Squeeze against a
// concrete ceiling instead, or there is nothing to take a percentage of.
const ASSUMED_UNLIMITED_BYTES = 512 * 1024 * 1024;

export async function memoryPressure(
  target: string,
  limitPct: number,
): Promise<ActionResult> {
  const container = await resolveDemoContainer(target);

  const info = await container.handle.inspect();
  const prevMemory = info.HostConfig?.Memory ?? 0;
  const prevSwap = info.HostConfig?.MemorySwap ?? 0;

  const baseline = prevMemory > 0 ? prevMemory : ASSUMED_UNLIMITED_BYTES;
  const squeezed = Math.max(MIN_BYTES, Math.floor((baseline * limitPct) / 100));

  // Pin swap to the same value: leaving it higher lets the kernel swap instead
  // of applying pressure, and the fault quietly does nothing.
  await container.handle.update({ Memory: squeezed, MemorySwap: squeezed });

  const mb = (n: number) => `${Math.round(n / 1024 / 1024)}MB`;
  return {
    target: container.name,
    detail:
      `squeezed ${container.name} memory ${mb(baseline)} -> ${mb(squeezed)} ` +
      `(${limitPct}%${prevMemory > 0 ? "" : ", no compose limit — assumed 512MB"})`,
    revert: async () => {
      // Restore exactly what was there. 0 legitimately means "unlimited" here,
      // and unlike CpuQuota, Docker honours 0 for memory as removing the limit.
      await container.handle
        .update({ Memory: prevMemory, MemorySwap: prevSwap })
        .catch(async () => {
          // A container OOM-killed and restarted mid-window may reject an
          // update aimed at the old instance; re-resolve and retry once.
          const fresh = await resolveDemoContainer(target);
          await fresh.handle
            .update({ Memory: prevMemory, MemorySwap: prevSwap })
            .catch(() => {});
        });
    },
  };
}
