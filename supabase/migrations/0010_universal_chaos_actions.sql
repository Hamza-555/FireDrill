-- 0010: universal chaos actions.
--
-- The original four actions split unevenly: kill-restart and cpu-stress act on
-- any container, but latency and errors are flagd-driven and therefore only
-- work on the handful of services the demo happens to have written failure
-- flags for. That made most of the service catalog untestable, and any change
-- to the demo's flag set silently shrank what FireDrill could do.
--
-- These three are Docker-level, so they apply to EVERY container in the target
-- project and stay working regardless of the app's own feature flags:
--   pause             — freeze the process; callers see hangs and timeouts
--   memory-pressure   — squeeze the memory limit toward OOM
--   network-partition — detach from its networks; callers see connection errors
--
-- ALTER TYPE ... ADD VALUE is transaction-safe on PG12+ as long as the new
-- value is not also USED in this transaction. It is not; only later inserts
-- reference it.
alter type public.chaos_action add value if not exists 'pause';
alter type public.chaos_action add value if not exists 'memory-pressure';
alter type public.chaos_action add value if not exists 'network-partition';
