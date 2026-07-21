// Chaos action: errors — NOT YET IMPLEMENTED.
//
// You cannot force an app to return 5xx from outside via Docker alone. This
// needs either the demo's own flagd failure flags or a fault-injecting proxy
// in front of the service. Deferred until after the docker-native pair
// (kill-restart, cpu-stress) proves the full loop.
export function errorsNotImplemented(): never {
  throw new Error(
    "errors action is not implemented yet (needs flagd flags or a proxy)",
  );
}
