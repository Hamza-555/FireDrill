// NodeSDK bootstrap — OTLP http exporter -> local SigNoz.
// Every Node app (agent, runner) calls initOtel() first thing at startup,
// BEFORE importing anything that creates spans.
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { Resource } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

let sdk: NodeSDK | null = null;

export function initOtel(serviceName: string): NodeSDK {
  if (sdk) return sdk;

  // Ingest endpoint. Self-hosted SigNoz: the collector on :4318 (no auth).
  // SigNoz Cloud: https://ingest.<region>.signoz.cloud + an ingestion key.
  const endpoint =
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:4318";

  // Ingestion key is the WRITE credential — distinct from SIGNOZ_API_KEY,
  // which packages/signoz uses for the read/alert/dashboard path.
  const ingestionKey = process.env.SIGNOZ_INGESTION_KEY;
  const headers = ingestionKey
    ? { "signoz-ingestion-key": ingestionKey }
    : undefined;

  sdk = new NodeSDK({
    resource: new Resource({ [ATTR_SERVICE_NAME]: serviceName }),
    traceExporter: new OTLPTraceExporter({
      url: `${endpoint}/v1/traces`,
      headers,
    }),
  });
  sdk.start();

  const shutdown = () => {
    sdk
      ?.shutdown()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);

  return sdk;
}
