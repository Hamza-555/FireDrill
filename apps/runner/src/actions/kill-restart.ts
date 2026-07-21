// Chaos action: kill-restart.
//
// SIGKILL the target container, then start it back up. The demo runs with
// `restart: unless-stopped`, so Docker would revive it on its own; we start it
// explicitly too so recovery is deterministic and doesn't depend on the policy.
// Observable impact: in-flight requests fail and the service is briefly absent
// from traces — a clean "did anything alert?" test.
import { resolveDemoContainer, type DemoContainer } from "../lib/docker";

export interface ActionResult {
  container: DemoContainer;
  detail: string;
  // No-op for kill-restart: recovery is the restart itself, nothing to undo.
  revert?: () => Promise<void>;
}

export async function killRestart(target: string): Promise<ActionResult> {
  const container = await resolveDemoContainer(target);

  // 409/304 come back if it's already stopped/restarting — not fatal here.
  await container.handle.kill({ signal: "SIGKILL" }).catch(() => {});
  await container.handle.start().catch(() => {});

  return {
    container,
    detail: `SIGKILL ${container.name}, then restarted`,
  };
}
