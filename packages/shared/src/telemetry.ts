import { z } from "zod";
import { ActionType } from "./experiment";

// DB row: ai_spend — rolled up from gen_ai.* spans per agent LLM call.
// org_id is carried explicitly so spend is RLS-scoped even when the call isn't
// tied to an experiment (experiment_id null, e.g. report generation).
export const AiSpend = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  experiment_id: z.string().uuid().nullable(),
  stage: z.string(),
  tokens_in: z.number().int().min(0),
  tokens_out: z.number().int().min(0),
  cost_usd: z.number().min(0),
  created_at: z.string().datetime({ offset: true }),
});
export type AiSpend = z.infer<typeof AiSpend>;

// Attributes attached by withLLMSpan (packages/otel/genai.ts).
// Follows OpenTelemetry GenAI semantic conventions.
export const GENAI_ATTR = {
  SYSTEM: "gen_ai.system",
  OPERATION: "gen_ai.operation.name",
  REQUEST_MODEL: "gen_ai.request.model",
  RESPONSE_MODEL: "gen_ai.response.model",
  INPUT_TOKENS: "gen_ai.usage.input_tokens",
  OUTPUT_TOKENS: "gen_ai.usage.output_tokens",
  // custom (not in semconv, prefixed to avoid collision)
  COST_USD: "firedrill.gen_ai.cost.usd",
  PIPELINE_STAGE: "firedrill.pipeline.stage",
  // Which of the five agents made the call. Redundant with PIPELINE_STAGE
  // today — it is derived from it — but it is the label a human wants on a
  // chart. "Audit Agent spent $0.21" reads; "05-audit spent $0.21" needs a
  // decoder ring, and the stage filename is an implementation detail that
  // should be free to change without breaking someone's dashboard.
  AGENT: "firedrill.agent",
  EXPERIMENT_ID: "firedrill.experiment.id",
} as const;

// Runner API contract (agent -> runner), authed via shared secret header.
//
// action_type reuses ActionType rather than restating the list. It was a
// duplicated inline enum, and it had already drifted: adding an action to
// ActionType left the wire contract silently rejecting it, so the runner
// refused a fault the planner was allowed to choose.
export const RunnerRequest = z.object({
  experiment_id: z.string().uuid(),
  action_type: ActionType,
  params: z.record(z.unknown()),
});
export type RunnerRequest = z.infer<typeof RunnerRequest>;

export const RunnerResponse = z.object({
  ok: z.boolean(),
  action_type: z.string(),
  target_container: z.string(),
  started_at: z.string(),
  detail: z.string().optional(),
});
export type RunnerResponse = z.infer<typeof RunnerResponse>;
