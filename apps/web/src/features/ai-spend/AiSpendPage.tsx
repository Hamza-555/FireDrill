import { Page, Placeholder } from "@/app/page";

export function AiSpendPage() {
  return (
    <Page
      title="AI Spend"
      subtitle="What the agent's own reasoning cost, from GenAI semconv spans."
    >
      <Placeholder note="Day 4 wing: sum ai_spend per experiment and overall. Numbers come from withLLMSpan's usage roll-up, so this agrees with the gen_ai.* spans in SigNoz by construction." />
    </Page>
  );
}
