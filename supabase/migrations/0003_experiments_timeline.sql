-- 0003: experiments + experiment_events (the live timeline — heart of the app)
-- experiment_events is written by the agent (service-role key) and consumed by
-- the web app via Supabase Realtime.

create type public.experiment_status as enum (
  'planned', 'running', 'observing', 'auditing', 'completed', 'failed', 'aborted'
);

create type public.chaos_action as enum (
  'latency', 'errors', 'kill-restart', 'cpu-stress'
);

create table public.experiments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  service_id uuid not null references public.services(id) on delete cascade,
  hypothesis text not null,
  action_type public.chaos_action not null,
  params jsonb not null default '{}',
  expected_detection jsonb not null default '{}',
  status public.experiment_status not null default 'planned',
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now()
);

create type public.experiment_event_type as enum (
  'planned', 'injected', 'impact_observed', 'alert_fired', 'alert_missed',
  'audit', 'remediation_proposed', 'approval', 'remediation_applied', 'completed'
);

create table public.experiment_events (
  id uuid primary key default gen_random_uuid(),
  experiment_id uuid not null references public.experiments(id) on delete cascade,
  type public.experiment_event_type not null,
  actor text not null default 'agent',
  body jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index experiments_org_idx on public.experiments (org_id, created_at desc);
create index experiments_service_idx on public.experiments (service_id);
create index experiment_events_exp_idx on public.experiment_events (experiment_id, created_at);

-- ── RLS ───────────────────────────────────────────────────────────
alter table public.experiments enable row level security;
alter table public.experiment_events enable row level security;

create policy "experiments: members read" on public.experiments
  for select using (public.is_org_member(org_id));
create policy "experiments: operator write" on public.experiments
  for all using (public.has_org_role(org_id, array['admin','operator']::public.org_role[]))
  with check (public.has_org_role(org_id, array['admin','operator']::public.org_role[]));

-- events inherit org scoping through their experiment
create policy "experiment_events: members read" on public.experiment_events
  for select using (
    exists (
      select 1 from public.experiments e
      where e.id = experiment_id and public.is_org_member(e.org_id)
    )
  );
-- web never inserts events; agent does via service-role key (bypasses RLS).

-- ── Realtime ──────────────────────────────────────────────────────
-- Expose the live timeline (and experiment status changes) on the
-- supabase_realtime publication so the web app can subscribe.
alter publication supabase_realtime add table public.experiment_events;
alter publication supabase_realtime add table public.experiments;
