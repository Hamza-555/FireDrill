// withLLMSpan(): wraps every Anthropic SDK call in a span with GenAI semconv:
// gen_ai.system, gen_ai.request.model, gen_ai.usage.input_tokens,
// gen_ai.usage.output_tokens, gen_ai.cost.usd (computed).
// RULE: no raw anthropic.messages.create() calls anywhere — always via this wrapper.
