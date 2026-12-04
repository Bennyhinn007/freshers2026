-- =============================================================================
-- Row Level Security and privileges
--
-- Model: deny by default.
-- * RLS is enabled on every table and NO policies grant anon/authenticated
--   access to rows, so the Data API (PostgREST) cannot read or write any table
--   directly, not even for admins.
-- * Table privileges are revoked from anon, authenticated and service_role
--   (RLS does not cover TRUNCATE, privileges do).
-- * All access goes through SECURITY DEFINER functions with explicit
--   EXECUTE grants:
--     anon/authenticated : get_public_event, get_public_results
--     authenticated      : is_admin, admin_* (each checks the admin allowlist)
--     service_role       : verify_voter, cast_ballot, rate_limit_check, service_*
-- =============================================================================

alter table public.events          enable row level security;
alter table public.event_counters  enable row level security;
alter table public.categories      enable row level security;
alter table public.participants    enable row level security;
alter table public.voters          enable row level security;
alter table public.voter_codes     enable row level security;
alter table public.ballots         enable row level security;
alter table public.votes           enable row level security;
alter table public.admin_users     enable row level security;
alter table public.audit_logs      enable row level security;
alter table public.rate_limits     enable row level security;

-- FORCE ROW LEVEL SECURITY is intentionally not used: the SECURITY DEFINER
-- functions run as the table owner and rely on the owner bypass.

revoke all on all tables in schema public from anon, authenticated, service_role;
revoke all on all sequences in schema public from anon, authenticated, service_role;
revoke all on all functions in schema public from public, anon, authenticated, service_role;

revoke all on schema private from public, anon, authenticated, service_role;
revoke all on all functions in schema private from public, anon, authenticated, service_role;

-- Future objects created by the migration role are not exposed automatically.
alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated, service_role;

-- Public read API
grant execute on function public.get_public_event(text) to anon, authenticated, service_role;
grant execute on function public.get_public_results(text) to anon, authenticated, service_role;

-- Admin API (authorization enforced inside each function)
grant execute on function public.is_admin() to authenticated;
grant execute on function public.admin_get_dashboard(text) to authenticated;
grant execute on function public.admin_transition_event(uuid, text) to authenticated;
grant execute on function public.admin_update_event_settings(uuid, boolean, integer) to authenticated;
grant execute on function public.admin_update_participant(uuid, text, text, boolean) to authenticated;
grant execute on function public.admin_import_voters(uuid, jsonb) to authenticated;
grant execute on function public.admin_remove_voter(uuid) to authenticated;
grant execute on function public.admin_list_voters(uuid, text, text, integer, integer) to authenticated;
grant execute on function public.admin_create_codes(uuid, jsonb) to authenticated;
grant execute on function public.admin_list_codes(uuid, text, integer, integer) to authenticated;
grant execute on function public.admin_assign_codes(uuid) to authenticated;
grant execute on function public.admin_set_code_assignment(uuid, uuid) to authenticated;
grant execute on function public.admin_revoke_code(uuid, text) to authenticated;
grant execute on function public.admin_replace_code(uuid, text, text, text) to authenticated;
grant execute on function public.admin_export_codes(uuid, uuid[], text) to authenticated;
grant execute on function public.admin_get_results(uuid) to authenticated;
grant execute on function public.admin_list_audit_logs(uuid, integer, integer) to authenticated;
grant execute on function public.admin_record_action(uuid, text, text, text, jsonb) to authenticated;

-- Voting API: only the application server (service_role key, server-side only)
grant execute on function public.verify_voter(text, text, text, text, integer, text) to service_role;
grant execute on function public.cast_ballot(text, text, text, text, integer, text, uuid[], uuid) to service_role;
grant execute on function public.rate_limit_check(jsonb) to service_role;

-- Admin allowlist bootstrap (scripts/create-admin.ts)
grant execute on function public.service_grant_admin(text) to service_role;
grant execute on function public.service_revoke_admin(text) to service_role;

-- Test-only API (refuses non-test events)
grant execute on function public.service_create_test_event(text, boolean, integer) to service_role;
grant execute on function public.service_transition_test_event(uuid, text) to service_role;
grant execute on function public.service_import_test_voters(uuid, jsonb) to service_role;
grant execute on function public.service_add_test_codes(uuid, jsonb) to service_role;
grant execute on function public.service_assign_test_codes(uuid) to service_role;
grant execute on function public.service_test_results(uuid) to service_role;
grant execute on function public.service_purge_test_event(uuid) to service_role;
