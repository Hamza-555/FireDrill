-- 0004: findings — what 05-audit concludes from the observation facts.
-- One experiment yields zero or more findings (resilience or observability
-- gaps). Written by the agent (service-role); read by the web app; surfaced on
-- the Findings page and (live) on the experiment timeline.

create type public.finding_kind as enum ('resilience_gap', 'observability_gap');
create type public.finding_severity as enum ('critical', 'high', 'medium', 'low');

create table public.findings (
  id uuid primary key default gen_random_uuid(),
  experiment_id uuid not null references public.experiments(id) on delete cascade,
  kind public.finding_kind not null,
  severity public.finding_severity not null,
  title text not null,
  explanation_md text not null default '',
  evidence jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index findings_experiment_idx on public.findings (experiment_id, created_at);

-- ── RLS ───────────────────────────────────────────────────────────
-- Scoped through the parent experiment's org, exactly like experiment_events.
-- The agent writes via the service-role key (bypasses RLS); the web never
-- inserts findings.
alter table public.findings enable row level security;

create policy "findings: members read" on public.findings
  for select using (
    exists (
      select 1 from public.experiments e
      where e.id = experiment_id and public.is_org_member(e.org_id)
    )
  );

-- ── Realtime ──────────────────────────────────────────────────────
-- Findings appear live on the experiment timeline as the audit produces them.
alter publication supabase_realtime add table public.findings;
