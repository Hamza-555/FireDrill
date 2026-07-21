// Chaos action: cpu-stress.
//
// Rather than run a stress binary inside the target (most demo containers are
// distroless and have no shell), we induce CPU *pressure* by throttling the
// container's CFS quota. Starving it of CPU produces the same observable
// symptom as a CPU-bound incident — latency climbs, throughput drops — and is
// fully reversible: we restore the prior quota when the window ends.
//
// cpu_load_pct is read as intensity: higher pct = tighter throttle. 90 leaves
// the service ~10% of one core.
import { resolveDemoContainer } from "../lib/docker";
import type { ActionResult } from "./types";

const PERIOD_US = 100_000; // CFS period: 100ms

export async function cpuStress(
  target: string,
  cpuLoadPct: number,
): Promise<ActionResult> {
  const container = await resolveDemoContainer(target);

  const info = await container.handle.inspect();
  const prevQuota = info.HostConfig?.CpuQuota ?? 0; // 0 = unlimited
  const prevPeriod = info.HostConfig?.CpuPeriod ?? 0;

  // Leave (100 - load)% of a single core, never below 5%.
  const allowed = Math.max(0.05, (100 - cpuLoadPct) / 100);
  const quota = Math.round(PERIOD_US * allowed);

  await container.handle.update({ CpuPeriod: PERIOD_US, CpuQuota: quota });

  return {
    target: container.name,
    detail: `throttled ${container.name} to ~${Math.round(allowed * 100)}% of one core`,
    revert: async () => {
      // Docker's update treats CpuQuota:0 as "leave unchanged", NOT "reset", so
      // restoring a captured 0 would silently keep the throttle. Use -1 to
      // actually clear the limit; restore a real prior quota as-is.
      await container.handle.update({
        CpuPeriod: prevPeriod > 0 ? prevPeriod : PERIOD_US,
        CpuQuota: prevQuota > 0 ? prevQuota : -1,
      });
    },
  };
}
