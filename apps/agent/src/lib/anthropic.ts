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
        messages: [{ role: "user", content: args.user }],
      }),
  );

  const toolUse = result.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") {
    throw new Error(
      `${args.stage}: model did not call ${args.toolName} (stop_reason=${result.stop_reason})`,
    );
  }

  // Throws on mismatch — better a loud failure here than a malformed row.
  const value = args.schema.parse(toolUse.input);
  return { value, usage };
}
