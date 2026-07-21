-- 0006: reports (shareable resilience report) + ai_spend (agent LLM cost).

-- ── reports ───────────────────────────────────────────────────────
-- A generated markdown report, shareable by an unguessable slug WITHOUT auth
-- (the public /r/:slug route). The slug is a capability URL: anyone holding it
-- can read the report, which is the point of a shareable link.
create table public.reports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  content_md text not null,
  share_slug text not null unique,
  generated_at timestamptz not null default now()
);

create index reports_org_idx on public.reports (org_id);

alter table public.reports enable row level security;

-- Public read: reports are shareable by slug, so select is open (the slug is
-- the secret). Writes are restricted to org operators; the agent uses the
-- service-role key.
create policy "reports: public read" on public.reports
  for select using (true);
create policy "reports: operator write" on public.reports
  for all using (public.has_org_role(org_id, array['admin','operator']::public.org_role[]))
  with check (public.has_org_role(org_id, array['admin','operator']::public.org_role[]));

-- ── ai_spend ──────────────────────────────────────────────────────
-- One row per agent LLM call, rolled up from the gen_ai.* spans. org_id is
-- carried explicitly (not in the bare spec) so spend is RLS-scoped even for
-- non-experiment calls (e.g. report generation), where experiment_id is null.
create table public.ai_spend (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  experiment_id uuid references public.experiments(id) on delete cascade,
  stage text not null default '',
  tokens_in integer not null default 0,
  tokens_out integer not null default 0,
  cost_usd numeric(12,6) not null default 0,
  created_at timestamptz not null default now()
);

create index ai_spend_org_idx on public.ai_spend (org_id, created_at);
create index ai_spend_experiment_idx on public.ai_spend (experiment_id);

alter table public.ai_spend enable row level security;

create policy "ai_spend: members read" on public.ai_spend
  for select using (public.is_org_member(org_id));
-- Written only by the agent (service-role key, bypasses RLS).

-- ── Realtime ──────────────────────────────────────────────────────
-- The AI-spend dashboard updates live as the agent burns tokens.
alter publication supabase_realtime add table public.ai_spend;
