-- =============================================================================
-- Seed data (run by `supabase db reset` after the migrations).
--
-- The live event, its 4 categories and 12 participants are created by the
-- migration 20261204000600_seed_freshers_2026.sql so that `supabase db push`
-- seeds hosted projects too. This file repeats the same idempotent step for
-- local resets and adds nothing else: voters come from the CSV import,
-- voting codes are generated in /admin/codes, and admins are added with
-- `npm run create-admin`.
-- =============================================================================

do $$
begin
  if not exists (select 1 from public.events where slug = 'freshers-2026') then
    perform private.create_event(
      'freshers-2026',
      'Freshers 2026',
      'Guru Nanak Dev Engineering College, Bidar',
      'CSE (IoT & Cybersecurity including Blockchain Technology)',
      false,
      true,
      180);
  end if;
end;
$$;
