// withLLMSpan(): wraps every Anthropic SDK call in a span with GenAI semconv.
// RULE (CLAUDE.md): no raw anthropic.messages.create() anywhere — always via
// this wrapper. It records gen_ai.* attributes + computed cost, and returns
// the usage roll-up the caller persists into ai_spend.
import { trace, SpanStatusCode } from "@opentelemetry/api";
import { GENAI_ATTR, agentForSpendStage } from "@firedrill/shared";

const tracer = trace.getTracer("firedrill-genai");

// USD per 1M tokens (input / output). Cached 2026-06; update if models change.
const PRICING: Record<string, { input: number; output: number }> = {
  "claude-opus-4-8": { input: 5.0, output: 25.0 },
  "claude-opus-4-7": { input: 5.0, output: 25.0 },
  "claude-sonnet-5": { input: 3.0, output: 15.0 },
  "claude-sonnet-4-6": { input: 3.0, output: 15.0 },
  "claude-haiku-4-5": { input: 1.0, output: 5.0 },
};

export function computeCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  // exact match first, then prefix match (date-suffixed full IDs)
  const price =
    PRICING[model] ??
    Object.entries(PRICING).find(([id]) => model.startsWith(id))?.[1];
  if (!price) return 0;
  return (
    (inputTokens * price.input + outputTokens * price.output) / 1_000_000
  );
}

export interface LLMSpanMeta {
  /** pipeline stage, e.g. "02-plan" | "05-audit" | "06-remediate" | "report" */
  stage: string;
  model: string;
  experimentId?: string;
  operation?: string; // gen_ai.operation.name, default "chat"
}

export interface LLMUsage {
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
}

// Minimal shape of an Anthropic Messages API response we need.
interface HasUsage {
  usage: { input_tokens: number; output_tokens: number };
  model?: string;
}

export async function withLLMSpan<T extends HasUsage>(
  meta: LLMSpanMeta,
  fn: () => Promise<T>,
): Promise<{ result: T; usage: LLMUsage }> {
  return tracer.startActiveSpan(
    `llm ${meta.stage}`,
    async (span) => {
      span.setAttribute(GENAI_ATTR.SYSTEM, "anthropic");
      span.setAttribute(GENAI_ATTR.OPERATION, meta.operation ?? "chat");
      span.setAttribute(GENAI_ATTR.REQUEST_MODEL, meta.model);
      span.setAttribute(GENAI_ATTR.PIPELINE_STAGE, meta.stage);
      // Stamp the agent that owns this stage, so SigNoz can group spend and
      // latency by "Planner Agent" rather than by "02-plan". Falls back to the
      // raw stage for anything the roster does not cover.
      const agent = agentForSpendStage(meta.stage);
      span.setAttribute(GENAI_ATTR.AGENT, agent?.name ?? meta.stage);
      if (meta.experimentId) {
        span.setAttribute(GENAI_ATTR.EXPERIMENT_ID, meta.experimentId);
      }
      try {
        const result = await fn();
        const model = result.model ?? meta.model;
        const tokens_in = result.usage.input_tokens;
        const tokens_out = result.usage.output_tokens;
        const cost_usd = computeCostUsd(model, tokens_in, tokens_out);

        span.setAttribute(GENAI_ATTR.RESPONSE_MODEL, model);
        span.setAttribute(GENAI_ATTR.INPUT_TOKENS, tokens_in);
        span.setAttribute(GENAI_ATTR.OUTPUT_TOKENS, tokens_out);
        span.setAttribute(GENAI_ATTR.COST_USD, cost_usd);
        span.setStatus({ code: SpanStatusCode.OK });

        return { result, usage: { tokens_in, tokens_out, cost_usd } };
      } catch (err) {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: err instanceof Error ? err.message : String(err),
        });
        span.recordException(err as Error);
        throw err;
      } finally {
        span.end();
      }
    },
  );
}
