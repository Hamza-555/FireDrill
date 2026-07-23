-- 0009: playbooks — declarative "what to attack, how, and what should notice".
--
-- One representation serves three surfaces: the one-click audit's service /
-- experiment checkboxes (an ad-hoc playbook), a hand-authored YAML playbook,
-- and an LLM-generated one. See packages/shared/src/playbook.ts for the schema
-- these jsonb columns hold — zod validates on the way in and on the way out.

-- ── audit_runs: what this run was asked to do, and how far it got ──
-- playbook: the resolved Playbook document driving the run. Null for legacy
-- rows and for the unconstrained "just audit something" click.
alter table public.audit_runs
  add column playbook jsonb;

-- A run now executes EVERY experiment its plan produced, one at a time, so a
-- single experiment_id no longer describes it. experiment_id is kept as the
-- one the UI jumps to (the first); these track the whole batch for progress.
alter table public.audit_runs
  add column experiment_ids uuid[] not null default '{}';
alter table public.audit_runs
  add column current_index integer not null default 0;
alter table public.audit_runs
  add column total_experiments integer not null default 0;

-- ── playbooks: saved, reusable drills ─────────────────────────────
create table public.playbooks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  name text not null,
  description text,
  -- The full Playbook document (apiVersion/kind/metadata/spec).
  spec jsonb not null,
  -- Provenance: how this playbook came to exist. "ai" rows were generated from
  -- a natural-language ask and are worth reviewing before they run.
  source text not null default 'yaml' check (source in ('yaml', 'ai', 'ui')),
  -- The natural-language request an AI-generated playbook came from, kept so
  -- the artifact explains itself in review.
  prompt text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, name)
);

create index playbooks_org_idx on public.playbooks (org_id, created_at desc);

alter table public.playbooks enable row level security;

create policy "playbooks: members read" on public.playbooks
  for select using (public.is_org_member(org_id));

create policy "playbooks: operator write" on public.playbooks
  for all using (
    public.has_org_role(org_id, array['admin','operator']::public.org_role[])
  ) with check (
    public.has_org_role(org_id, array['admin','operator']::public.org_role[])
  );

-- Link a run back to the saved playbook it came from (null for ad-hoc runs).
alter table public.audit_runs
  add column playbook_id uuid references public.playbooks(id) on delete set null;

alter publication supabase_realtime add table public.playbooks;
