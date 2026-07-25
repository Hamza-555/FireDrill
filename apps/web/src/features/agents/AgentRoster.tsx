// The five agents, on the page a judge (or a new operator) sees first.
//
// The architecture was always five specialists handing work to each other; the
// UI just never said so, which made a run read as one anonymous process with a
// spinner. This is the legend for everything else: once you know who Chaos and
// Audit are, the timeline's attribution chips and the run progress readout
// stop being decoration and start being a story.
//
// The "no model" markers are the point, not an apology. Recon derives a
// dependency graph from trace data and Chaos executes one of seven whitelisted
// actions; neither involves a judgment call, so neither gets a model. Claiming
// five reasoning agents would be easy and false.
import { AGENTS, AGENT_ORDER, type AgentSpec } from "@firedrill/shared";
import { Card, SectionHeading } from "@/ui/primitives";
import { AGENT_COLOR } from "@/ui/status";

export function AgentRoster() {
  return (
    <section className="space-y-3">
      <SectionHeading
        title="The five agents"
        hint="Each owns one stage of the drill and hands off to the next. Three reason with Claude; two are deterministic on purpose."
      />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {AGENT_ORDER.map((id, i) => (
          <AgentCard key={id} agent={AGENTS[id]} index={i} />
        ))}
      </div>
    </section>
  );
}

function AgentCard({ agent, index }: { agent: AgentSpec; index: number }) {
  const color = AGENT_COLOR[agent.id];
  return (
    <Card className="flex h-full flex-col gap-2.5">
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[0.6rem] font-semibold tabular-nums"
          style={{
            color,
            borderColor: `color-mix(in oklch, ${color} 35%, transparent)`,
            background: `color-mix(in oklch, ${color} 10%, transparent)`,
          }}
        >
          {index + 1}
        </span>
        <span className="font-medium leading-tight" style={{ color }}>
          {agent.name}
        </span>
      </div>

      <p className="text-xs leading-relaxed text-muted">{agent.role}</p>

      <div className="mt-auto space-y-2 pt-1">
        <div className="flex flex-wrap gap-1">
          {agent.tools.map((t) => (
            <span
              key={t}
              className="rounded border border-border px-1.5 py-0.5 text-[0.62rem] leading-tight text-faint"
            >
              {t}
            </span>
          ))}
        </div>
        <div className="text-[0.62rem] uppercase tracking-wider text-faint">
          {agent.reasons ? (
            <span style={{ color }}>◆ reasons with Claude</span>
          ) : (
            <span>○ deterministic — no model</span>
          )}
        </div>
      </div>
    </Card>
  );
}
