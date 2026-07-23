-- 0008: scope experiments, spend, and reports to the audit run that produced them.
--
-- Before this, a report generated at the end of a one-click audit aggregated
-- EVERY experiment / finding / dollar the org had ever accumulated, so each new
-- report restated all history instead of describing the run it came from.
-- Tagging the rows a run produced lets report.ts scope to exactly that run,
-- while an untagged (standalone) report still renders the all-time view.
--
-- All three columns are nullable + `on delete set null`: rows created outside a
-- one-click audit (the manual `pnpm … plan/report` scripts) legitimately have no
-- run, and deleting a run must not cascade away real experiments or spend.

alter table public.experiments
  add column audit_run_id uuid references public.audit_runs(id) on delete set null;

alter table public.ai_spend
  add column audit_run_id uuid references public.audit_runs(id) on delete set null;

alter table public.reports
  add column audit_run_id uuid references public.audit_runs(id) on delete set null;

create index experiments_audit_run_idx on public.experiments (audit_run_id);
create index ai_spend_audit_run_idx on public.ai_spend (audit_run_id);
create index reports_audit_run_idx on public.reports (audit_run_id);
