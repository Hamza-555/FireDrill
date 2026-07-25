-- 0012: services.emits_telemetry
--
-- Recon learns the catalog from traces, so it only ever sees services that
-- instrument themselves. But some of the most interesting things to break emit
-- nothing of their own:
--   otel-collector — taking it down is a total observability outage, the single
--                    most on-point experiment this product can run
--   valkey-cart    — the cart cache; killing it is a cache outage
--   astronomy-db   — the product database; throttling it is a DB slowdown
--
-- They are perfectly breakable (the runner sees them in Docker) and their
-- impact is fully measurable — just on their CALLERS, which the observe stage
-- already records. What was missing was a services row to hang an experiment
-- on, so they were silently untestable.
--
-- This column marks those rows: real targets, no self-telemetry. Scorecards and
-- any UI that reports a service's own error rate should skip them rather than
-- render a misleading zero.
alter table public.services
  add column if not exists emits_telemetry boolean not null default true;

comment on column public.services.emits_telemetry is
  'False for containers discovered via the runner rather than traces (caches, databases, the collector). They are valid chaos targets, but their impact is only visible on callers.';
