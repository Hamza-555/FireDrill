// Structured LLM calls for the agent pipeline.
//
// HARD RULE (CLAUDE.md): no raw anthropic.messages.create() anywhere — every
// call goes through withLLMSpan so it emits GenAI semconv telemetry from the
// first token. This module is the ONLY place the Anthropic SDK is imported;
// 02-plan / 05-audit / 06-remediate all call structuredLLM().
//
// Structured output is done with tool-use: we hand Claude a single tool whose
// input_schema is the JSON Schema of the caller's zod type and force
// tool_choice to it, so the model must reply with a schema-shaped object. We
// still zod-parse the tool input — the schema constrains the model but only
// zod actually guarantees the shape before it hits the DB.
import Anthropic from "@anthropic-ai/sdk";
import { withLLMSpan, type LLMUsage } from "@firedrill/otel";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { z } from "zod";

let client: Anthropic | null = null;

function anthropic(): Anthropic {
  if (client) return client;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
  client = new Anthropic({ apiKey });
  return client;
}

// Overridable so a demo can pin a cheaper/faster model without code changes.
export const DEFAULT_MODEL = process.env.FIREDRILL_MODEL ?? "claude-sonnet-5";

// Corrective retries on invalid structured output before giving up.
const MAX_ATTEMPTS = 3;

export interface StructuredArgs<T> {
  stage: string; // pipeline stage, becomes gen_ai span name + attribute
  schema: z.ZodType<T>;
  toolName: string;
  toolDescription: string;
  system: string;
  user: string;
  model?: string;
  maxTokens?: number;
  experimentId?: string;
}

export async function structuredLLM<T>(
  args: StructuredArgs<T>,
): Promise<{ value: T; usage: LLMUsage }> {
  const model = args.model ?? DEFAULT_MODEL;

  // $refStrategy "none" inlines nested schemas — Anthropic tool input_schema
  // doesn't resolve #/definitions $refs, so a referenced sub-schema would
  // otherwise arrive empty.
  const inputSchema = zodToJsonSchema(args.schema, {
    $refStrategy: "none",
  }) as Anthropic.Tool.InputSchema;

  // Cumulative usage across attempts — a corrective retry still costs tokens and
  // ai_spend must reflect the true bill.
  const total: LLMUsage = { tokens_in: 0, tokens_out: 0, cost_usd: 0 };
  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: args.user },
  ];
  let lastError = "";
  let lastSnippet = "";

  // Retry with correction. The common failure is a tool call that OMITS a
  // required field (e.g. plan returns {reasoning} with no experiments) or
  // mistypes one — coerceToSchema can't invent a missing field, but feeding the
  // exact validation error back as a tool_result lets the model fix it in place.
  // Intermittent non-compliance that would otherwise abort a live audit run now
  // self-heals within MAX_ATTEMPTS.
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const { result, usage } = await withLLMSpan(
      {
        stage: args.stage,
        model,
        experimentId: args.experimentId,
      },
      () =>
        anthropic().messages.create({
          model,
          max_tokens: args.maxTokens ?? 2048,
          system: args.system,
          tools: [
            {
              name: args.toolName,
              description: args.toolDescription,
              input_schema: inputSchema,
            },
          ],
          tool_choice: { type: "tool", name: args.toolName },
          messages,
        }),
    );
    total.tokens_in += usage.tokens_in;
    total.tokens_out += usage.tokens_out;
    total.cost_usd += usage.cost_usd;

    const toolUse = result.content.find((b) => b.type === "tool_use");
    if (toolUse && toolUse.type === "tool_use") {
      const parsed = coerceToSchema(args.schema, toolUse.input);
      if (parsed.success) return { value: parsed.data, usage: total };

      lastError = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      lastSnippet = JSON.stringify(toolUse.input).slice(0, 400);

      if (attempt < MAX_ATTEMPTS) {
        messages.push({
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: toolUse.id,
              name: toolUse.name,
              input: toolUse.input,
            },
          ],
        });
        messages.push({
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: toolUse.id,
              is_error: true,
              content: `That ${args.toolName} call failed validation: ${lastError}. Call ${args.toolName} again with EVERY required field present and correctly typed.`,
            },
          ],
        });
      }
    } else {
      // tool_choice forces a tool call, so this is rare — retry the same prompt.
      lastError = `model did not call ${args.toolName} (stop_reason=${result.stop_reason})`;
      lastSnippet = "";
    }
  }

  throw new Error(
    `${args.stage}: tool output failed validation after ${MAX_ATTEMPTS} attempts ` +
      `(out_tokens=${total.tokens_out}). ${lastError}. Raw input: ${lastSnippet}`,
  );
}

// Models sometimes JSON-stringify structured tool output instead of emitting it
// natively — e.g. returning {"findings": "{\"findings\":[…],\"summary\":…}"}
// where the whole object got serialized into one string field. Try the input as
// given; if that fails, try any string field parsed as JSON, then try parsing
// every string-that-looks-like-JSON field in place. Purely a recovery layer —
// well-formed output takes the fast path and never touches this.
function coerceToSchema<T>(
  schema: z.ZodType<T>,
  input: unknown,
): ReturnType<z.ZodType<T>["safeParse"]> {
  const direct = schema.safeParse(input);
  if (direct.success) return direct;

  if (input && typeof input === "object") {
    const looksJson = (v: unknown): v is string =>
      typeof v === "string" && /^\s*[[{]/.test(v);

    // Case 1: one field holds the entire object as a JSON string.
    for (const v of Object.values(input as Record<string, unknown>)) {
      if (looksJson(v)) {
        try {
          const attempt = schema.safeParse(JSON.parse(v));
          if (attempt.success) return attempt;
        } catch {
          /* not valid JSON — fall through */
        }
      }
    }

    // Case 2: individual fields were stringified in place.
    const fixed: Record<string, unknown> = { ...(input as Record<string, unknown>) };
    let changed = false;
    for (const [k, v] of Object.entries(fixed)) {
      if (looksJson(v)) {
        try {
          fixed[k] = JSON.parse(v as string);
          changed = true;
        } catch {
          /* leave as-is */
        }
      }
    }
    if (changed) {
      const attempt = schema.safeParse(fixed);
      if (attempt.success) return attempt;
    }
  }

  return direct; // original failure (best error messages)
}
