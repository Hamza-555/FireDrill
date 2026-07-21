// Chaos action: latency — implemented via the demo's flagd slowdown flags
// (imageSlowLoad, intlShippingSlowdown). See flagd.ts for the mechanism and the
// supported service->flag mapping.
export { injectLatency as latency } from "./flagd";
