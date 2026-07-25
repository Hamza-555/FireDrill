// The dashboard FireDrill builds about ITSELF, in SigNoz, through the same
// write path it uses to fix your monitoring.
//
// Every LLM call in the pipeline goes through withLLMSpan (packages/otel), which
// emits OpenTelemetry GenAI semantic-convention attributes — gen_ai.system,
// gen_ai.operation.name, gen_ai.request.model, gen_ai.usage.input_tokens,
// gen_ai.usage.output_tokens — plus a computed cost. Those spans ship to SigNoz
// like any other service's. So the agent's own reasoning is observable with
// exactly the tools it audits you with, and this stands up the board to prove
// it: cost, tokens, latency and call volume, broken down by which of the five
// agents spent them.
//
// Two deliberate choices:
//
// It is operator-invoked (`pnpm --filter @firedrill/agent self-dashboard`), not
// automatic. Writing to someone's SigNoz without them asking is the exact thing
// the approval gate exists to prevent, and "it was only a dashboard" is not a
// principle that survives contact with a second exception.
//
// The filter is `gen_ai.operation.name`, not `gen_ai.system = 'anthropic'`.
// GenAI semconv is vendor-neutral by design — the provider is an attribute
// precisely so it can change without breaking what you built on top — so the
// board keeps working if the model behind the agent ever does.
import { randomUUID } from "node:crypto";
import { signozFetch, signozBaseUrl } from "./client";

// `firedrill.agent EXISTS` is not redundant: spans emitted before that
// attribute was introduced still match the semconv filter, and without this
// they collapse into an unlabelled `null` series on every panel.
const LLM_SPANS = "gen_ai.operation.name = 'chat' AND firedrill.agent EXISTS";
// firedrill.agent carries the display name ("Audit Agent"); firedrill.pipeline
// .stage carries the filename ("05-audit"). Group on the former — a chart is
// read by a person. Spans emitted before the attribute existed will not appear
// in these panels; a single drill repopulates them.
const BY_AGENT = "firedrill.agent";

interface PanelSpec {
  title: string;
  description: string;
  /** Aggregation expression, e.g. "sum(gen_ai.usage.input_tokens)". */
  expression: string;
  /** Attribute to break the series down by. */
  groupBy?: string;
}

// Ordered for reading, not for symmetry: cost first, because "what did the
// agent spend" is the question anyone actually opens this for.
const PANELS: PanelSpec[] = [
  {
    title: "Cost by agent (USD)",
    description:
      "What each of the five agents spent on reasoning. Recon and Chaos never appear — neither calls a model.",
    expression: "sum(firedrill.gen_ai.cost.usd)",
    groupBy: BY_AGENT,
  },
  {
    title: "LLM calls by agent",
    description: "Call volume per pipeline stage.",
    expression: "count()",
    groupBy: BY_AGENT,
  },
  {
    title: "Input tokens by agent",
    description:
      "Prompt size. The Audit agent dominates: it carries the fault's measured behaviour as context.",
    expression: "sum(gen_ai.usage.input_tokens)",
    groupBy: BY_AGENT,
  },
  {
    title: "Output tokens by agent",
    description: "Generated tokens per stage — structured tool output, not prose.",
    expression: "sum(gen_ai.usage.output_tokens)",
    groupBy: BY_AGENT,
  },
  {
    title: "LLM call latency p99",
    description:
      "How long the agent waits to think. Directly bounds how fast a drill can run.",
    expression: "p99(durationNano)",
    groupBy: BY_AGENT,
  },
  {
    title: "Calls by model",
    description:
      "Which model answered. gen_ai.response.model is semconv, so this panel survives a provider change.",
    expression: "count()",
    groupBy: "gen_ai.response.model",
  },
];

function toWidget(panel: PanelSpec) {
  const queryData: Record<string, unknown> = {
    queryName: "A",
    expression: "A",
    disabled: false,
    dataSource: "traces",
    stepInterval: 60,
    aggregations: [{ expression: panel.expression }],
    filter: { expression: LLM_SPANS },
  };
  if (panel.groupBy) queryData.groupBy = [{ name: panel.groupBy }];

  return {
    id: randomUUID(),
    title: panel.title,
    description: panel.description,
    panelTypes: "graph",
    query: {
      queryType: "builder",
      builder: { queryData: [queryData], queryFormulas: [] },
    },
  };
}

export interface SelfDashboard {
  id: string;
  title: string;
  url: string;
  /** True when a board with this title already existed and was reused. */
  alreadyExisted: boolean;
}

const TITLE = "FireDrill — Agent Self-Observability";

interface RawDashboard {
  id?: string;
  data?: { title?: string };
}

/**
 * Create (or find) the agent's self-observability dashboard.
 *
 * Idempotent by title, for the same reason createAlertRule is: SigNoz will
 * happily store a dozen boards with identical names, and running a demo twice
 * should not leave a mess behind.
 */
export async function createSelfObservabilityDashboard(): Promise<SelfDashboard> {
  const existing = await signozFetch<{ data?: RawDashboard[] }>(
    "/api/v1/dashboards",
  ).catch(() => ({ data: [] as RawDashboard[] }));

  const found = (existing.data ?? []).find((d) => d.data?.title === TITLE);
  if (found?.id) {
    return {
      id: String(found.id),
      title: TITLE,
      url: `${signozBaseUrl()}/dashboard/${found.id}`,
      alreadyExisted: true,
    };
  }

  const widgets = PANELS.map(toWidget);
  // Two columns, 6x6 cells each — same grid as the remediation dashboards.
  const layout = widgets.map((w, i) => ({
    i: w.id,
    x: (i % 2) * 6,
    y: Math.floor(i / 2) * 6,
    w: 6,
    h: 6,
  }));

  const res = await signozFetch<{ data?: { id?: string } }>("/api/v1/dashboards", {
    method: "POST",
    body: {
      title: TITLE,
      description:
        "Built by FireDrill, about FireDrill. Every LLM call the agent makes is wrapped in OpenTelemetry GenAI semconv attributes and shipped to SigNoz, so the agent's own reasoning — cost, tokens, latency, volume — is observable with the same tools it audits your services with. Created through the same SigNoz dashboard write path the Remediation Agent uses to fix your monitoring.",
      tags: ["firedrill", "self-observability", "genai"],
      layout,
      widgets,
      variables: {},
    },
  });

  const id = String(res.data?.id ?? "");
  return {
    id,
    title: TITLE,
    url: `${signozBaseUrl()}/dashboard/${id}`,
    alreadyExisted: false,
  };
}
