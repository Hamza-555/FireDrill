// Chaos action: latency — NOT YET IMPLEMENTED.
//
// Network latency needs tc/netem injected into the target's network namespace
// via a privileged helper container (Pumba-style), because the demo containers
// are distroless and carry no `tc` binary. Deferred until after the
// docker-native pair (kill-restart, cpu-stress) proves the full loop.
export function latencyNotImplemented(): never {
  throw new Error(
    "latency action is not implemented yet (needs a Pumba-style netem helper)",
  );
}
