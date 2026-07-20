-- Seed: demo org + demo-lite services + one sample experiment with timeline
-- events, so the web UI has something to render before the agent runs.
--
-- NOTE: sign up in the web app (or Supabase dashboard) FIRST, then run this —
-- the DO block attaches the earliest auth user as admin of the demo org.

do $$
declare
  v_org uuid;
  v_user uuid;
  v_svc_checkout uuid;
  v_svc_payment uuid;
  v_exp uuid;
begin
  -- demo org
  insert into public.orgs (name) values ('FireDrill Demo')
  returning id into v_org;

  -- attach earliest auth user as admin (skip if no users yet)
  select id into v_user from auth.users order by created_at limit 1;
  if v_user is not null then
    insert into public.org_members (org_id, user_id, role)
    values (v_org, v_user, 'admin')
    on conflict do nothing;
  end if;

  -- services (opentelemetry-demo-lite names)
  insert into public.services (org_id, name, signoz_service_name, resilience_score, observability_score)
  values
    (v_org, 'frontend',         'frontend',         null, null),
    (v_org, 'cart',             'cartservice',      null, null),
    (v_org, 'product-catalog',  'productcatalogservice', null, null),
    (v_org, 'currency',         'currencyservice',  null, null);

  insert into public.services (org_id, name, signoz_service_name, resilience_score, observability_score)
  values (v_org, 'checkout', 'checkoutservice', 72.5, 40.0)
  returning id into v_svc_checkout;

  insert into public.services (org_id, name, signoz_service_name, resilience_score, observability_score)
  values (v_org, 'payment', 'paymentservice', null, null)
  returning id into v_svc_payment;

  -- topology (subset; recon will overwrite with the real graph)
  insert into public.topology_edges (org_id, from_service, to_service) values
    (v_org, 'frontend', 'checkoutservice'),
    (v_org, 'frontend', 'cartservice'),
    (v_org, 'frontend', 'productcatalogservice'),
    (v_org, 'checkoutservice', 'paymentservice'),
    (v_org, 'checkoutservice', 'cartservice'),
    (v_org, 'checkoutservice', 'currencyservice');

  -- one completed sample experiment with a full timeline
  insert into public.experiments
    (org_id, service_id, hypothesis, action_type, params, expected_detection,
     status, started_at, ended_at)
  values
    (v_org, v_svc_payment,
     'If paymentservice returns 500s on 50% of requests, checkout error-rate alert should fire within 2 minutes.',
     'errors',
     '{"target_container":"payment","duration_s":120,"error_rate":0.5,"error_status_code":500}',
     '{"should_alert":true,"expected_alert_name":"checkout-error-rate","max_time_to_detect_s":120,"expected_signals":["traces","metrics"],"rationale":"Payment failures surface as checkout span errors."}',
     'completed', now() - interval '32 minutes', now() - interval '25 minutes')
  returning id into v_exp;

  insert into public.experiment_events (experiment_id, type, actor, body, created_at) values
    (v_exp, 'planned',        'agent',  '{"note":"Experiment designed from topology: paymentservice is a hard dependency of checkout."}', now() - interval '33 minutes'),
    (v_exp, 'injected',       'runner', '{"action":"errors","target_container":"payment","error_rate":0.5}', now() - interval '32 minutes'),
    (v_exp, 'impact_observed','agent',  '{"error_rate_before":0.01,"error_rate_during":0.47,"p99_latency_ms_during":900}', now() - interval '30 minutes'),
    (v_exp, 'alert_missed',   'agent',  '{"expected_alert":"checkout-error-rate","waited_s":240,"note":"No alert rule matched checkout error rate."}', now() - interval '28 minutes'),
    (v_exp, 'audit',          'agent',  '{"finding":"observability_gap","title":"Checkout failures are invisible to alerting"}', now() - interval '27 minutes'),
    (v_exp, 'completed',      'agent',  '{"resilience_score":72.5,"observability_score":40.0}', now() - interval '25 minutes');
end $$;
