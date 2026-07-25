-- 0018: say which service a finding is actually about.
--
-- Findings hang off an experiment, and scoring read the service straight off
-- that experiment. But a fault frequently shows up somewhere other than where
-- it was injected: kill a container and it emits nothing at all while its
-- CALLERS light up. The experiment library says so explicitly, signal_lands_on
-- is 'callers' for half the catalog.
--
-- So an auditor doing its job correctly writes findings about services that
-- were never the target, and every one of them was scored against the target.
-- Measured on a real run: a blind spot in recommendation's latency alerting
-- dropped product-catalog's observability score from 95 to 75, because
-- product-catalog was the service being drilled. Two reports twenty minutes
-- apart disagreed by 20 points about a service whose monitoring had not
-- changed.
--
-- Nullable, because the column is only meaningful for findings written after
-- this migration. Scoring falls back to the experiment's own service, which is
-- the pre-existing behaviour, so old rows keep scoring exactly as they did.
alter table public.findings add column service_name text;

comment on column public.findings.service_name is
  'Service this finding is about, which is not always the service that was attacked. Null means fall back to the experiment target.';
