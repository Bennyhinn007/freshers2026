-- =============================================================================
-- Seed: the live Freshers 2026 event with its 4 categories and 12 participants
-- (5M1-5M3, 5F1-5F3, 3M1-3M3, 3F1-3F3). Idempotent.
-- Participant names default to their codes; admins rename them (and add
-- photos) from /admin/participants while the event is in DRAFT.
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
