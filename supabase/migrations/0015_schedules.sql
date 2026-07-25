-- 0015: schedules — recurring drills, configured from the UI.
--
-- "It attacked our system 14 times last night" is the product's own claim about
-- itself, and until now it was aspirational: every drill needed someone to
-- click a button.
--
-- Recurrence is stored as ONE interval plus the next due time, not a cron
-- expression. Cron needs a parser, is easy to typo into something that fires
-- every minute forever, and is a poor thing to put in front of a user who wants
-- "nightly at 2am". The UI offers friendly cadences and translates; the agent
-- only ever asks "is next_run_at in the past" and adds the interval back on.
-- Adding the interval to the previous due time (rather than to `now`) keeps the
-- anchor, so a nightly drill stays at 2am instead of drifting later each run.
--
-- The agent executes these by INSERTing an audit_runs row — the same row the
-- one-click button writes — so a scheduled drill and a manual one travel the
-- identical code path. There is no second orchestrator to keep in sync.
create table public.schedules (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  name text not null,
  -- The Playbook to run, same representation the one-click audit builds from
  -- its checkboxes. One schema behind every way of starting a drill.
  playbook jsonb not null,
  interval_minutes integer not null check (interval_minutes >= 5),
  next_run_at timestamptz not null,
  enabled boolean not null default true,
  last_run_at timestamptz,
  -- Set when a fire is skipped, so the UI can explain a gap rather than
  -- leaving the operator to wonder why nothing happened.
  last_skip_reason text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The agent's due query.
create index schedules_due_idx on public.schedules (next_run_at)
  where enabled;

alter table public.schedules enable row level security;

create policy "schedules: members read" on public.schedules
  for select using (public.is_org_member(org_id));

-- Launching chaos on a timer is an operator action, exactly like launching it
-- by hand. A viewer can see the schedule and not create one.
create policy "schedules: operator insert" on public.schedules
  for insert with check (
    public.has_org_role(org_id, array['admin','operator']::public.org_role[])
  );

create policy "schedules: operator update" on public.schedules
  for update using (
    public.has_org_role(org_id, array['admin','operator']::public.org_role[])
  );

create policy "schedules: operator delete" on public.schedules
  for delete using (
    public.has_org_role(org_id, array['admin','operator']::public.org_role[])
  );

alter publication supabase_realtime add table public.schedules;
