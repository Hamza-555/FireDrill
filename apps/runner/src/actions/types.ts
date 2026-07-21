// Shared result shape for every chaos action.
//
// `target` is a human name for what was hit (a container for docker-native
// actions, a service for flagd actions) — it's echoed back to the agent and
// used to key the auto-revert registry. `revert`, when present, undoes the
// fault; the server schedules it after duration_s and runs it on shutdown.
export interface ActionResult {
  target: string;
  detail: string;
  revert?: () => Promise<void>;
}
