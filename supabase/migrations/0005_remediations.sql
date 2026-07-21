-- 0005: remediations — the fixes 06-remediate proposes for a finding.
-- Proposed by the agent (approval_state=pending). A human operator approves or
-- rejects in the web app; the agent watches for approval over Realtime and then
-- executes the fix (e.g. creates the alert rule in SigNoz), writing the outcome
-- back to `result` and flipping approval_state to applied/failed.

create type public.remediation_action as enum (
  'create_alert', 'create_dashboard', 'config_suggestion'
);
create type public.approval_state as enum (
  'pending', 'approved', 'rejected', 'applied', 'failed'
);

create table public.remediations (
  id uuid primary key default gen_random_uuid(),
  finding_id uuid not null references public.findings(id) on delete cascade,
  action_type public.remediation_action not null,
  payload jsonb not null default '{}',
  approval_state public.approval_state not null default 'pending',
  approved_by uuid references auth.users(id),
  applied_at timestamptz,
  result jsonb,
  created_at timestamptz not null default now()
);

create index remediations_finding_idx on public.remediations (finding_id, created_at);

-- ── RLS ───────────────────────────────────────────────────────────
-- Read: any member of the owning org (via finding -> experiment -> org).
-- Update: only admin/operator — this is the approve/reject control, and the
-- reason role is shown in the UI. Viewers can watch but not approve.
-- Insert + the eventual "applied" write are done by the agent (service-role).
alter table public.remediations enable row level security;

create policy "remediations: members read" on public.remediations
  for select using (
    exists (
      select 1 from public.findings f
      join public.experiments e on e.id = f.experiment_id
      where f.id = finding_id and public.is_org_member(e.org_id)
    )
  );

create policy "remediations: operator approve" on public.remediations
  for update using (
    exists (
      select 1 from public.findings f
      join public.experiments e on e.id = f.experiment_id
      where f.id = finding_id
        and public.has_org_role(e.org_id, array['admin','operator']::public.org_role[])
    )
  );

-- ── Realtime ──────────────────────────────────────────────────────
-- The agent subscribes to approval_state changes to trigger execution; the web
-- subscribes to reflect applied/failed results without a refresh.
alter publication supabase_realtime add table public.remediations;
