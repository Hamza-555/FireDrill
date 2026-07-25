-- 0013 — the remediation FireDrill cannot make inside SigNoz.
--
-- A telemetry blackout is invisible to every SigNoz alert rule: when ingestion
-- stops the query returns no series rather than a low value, so a threshold
-- rule has nothing to compare and never fires (measured — a span-volume rule
-- with operator "<" stayed inactive through a 3.5-minute total collector
-- outage, with and without alertOnAbsent).
--
-- The only honest fix lives outside the telemetry pipeline. `create_watchdog`
-- writes an n8n workflow that polls SigNoz on its own schedule and fails
-- loudly when nothing has arrived — the same human-approval gate as
-- create_alert, a different write target.

alter type public.remediation_action
  add value if not exists 'create_watchdog';
