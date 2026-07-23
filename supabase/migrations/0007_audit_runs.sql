-- 0007: audit_runs — the "one-click audit" orchestration request.
--
-- The primary CTA. The web inserts a row (status=requested); the agent server
-- subscribes over Realtime, runs the full spine for that org —
-- recon → plan → execute → observe → audit → remediate(propose) → report —
-- and updates status/stage/experiment_id/report_slug as it goes. The web watches
-- the row (to jump to the created experiment) and the experiment's own timeline
-- (already live via Realtime) to tell the story. Applying the proposed fixes
-- stays a separate human step (the RemediationsPanel gate) — this orchestrates
-- through PROPOSE, never auto-apply.

create type public.audit_run_status as enum (
  'requested', 'running', 'completed', 'failed'
);

create table public.audit_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  requested_by uuid references auth.users(id),
  -- Optional target; null = audit the whole system (agent picks from the plan).
  service_id uuid references public.services(id) on delete set null,
  status public.audit_run_status not null default 'requested',
  -- Current pipeline stage: recon|plan|execute|observe|audit|remediate|report|done.
  stage text,
  -- The experiment the plan stage created and the rest of the run drives.
  experiment_id uuid references public.experiments(id) on delete set null,
  report_slug text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index audit_runs_org_idx on public.audit_runs (org_id, created_at desc);

-- ── RLS ───────────────────────────────────────────────────────────
-- Read: any member of the owning org. Insert (trigger a run): admin/operator
-- only — the same gate as approving a fix; a run injects real chaos. The agent
-- (service-role) does every status update.
alter table public.audit_runs enable row level security;

create policy "audit_runs: members read" on public.audit_runs
  for select using (public.is_org_member(org_id));

create policy "audit_runs: operator insert" on public.audit_runs
  for insert with check (
    public.has_org_role(org_id, array['admin','operator']::public.org_role[])
    and requested_by = auth.uid()
  );

-- ── Realtime ──────────────────────────────────────────────────────
-- Agent subscribes to INSERT (new request); web subscribes to UPDATE (stage,
-- experiment_id, report_slug) to drive the CTA.
alter publication supabase_realtime add table public.audit_runs;
