-- =============================================================================
-- Integrity triggers: database-level guarantees that hold even if application
-- code (or a privileged SQL session) misbehaves.
--
-- Trigger functions that read other tables are SECURITY DEFINER: deferred
-- constraint triggers fire at COMMIT, outside the SECURITY DEFINER RPC that
-- caused them, i.e. as the API role, which has no table privileges.
-- =============================================================================

-- Deletions of ballots/votes/voted identities are only possible while purging
-- a test event through private.purge_test_event(), which sets this flag.
create or replace function private.is_purging()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(current_setting('app.purging_test_event', true), '') = 'on';
$$;

create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger events_touch_updated_at before update on public.events
  for each row execute function private.touch_updated_at();
create trigger participants_touch_updated_at before update on public.participants
  for each row execute function private.touch_updated_at();
create trigger voters_touch_updated_at before update on public.voters
  for each row execute function private.touch_updated_at();
create trigger voter_codes_touch_updated_at before update on public.voter_codes
  for each row execute function private.touch_updated_at();

-- -----------------------------------------------------------------------------
-- Event state machine: DRAFT -> OPEN -> CLOSED -> REVEALED, nothing else.
-- Configuration is frozen once the event leaves DRAFT.
-- -----------------------------------------------------------------------------
create or replace function private.enforce_event_rules()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id <> old.id or new.slug <> old.slug or new.is_test <> old.is_test then
    raise exception using errcode = 'P0001', message = 'EVENT_IMMUTABLE_FIELD',
      detail = 'Event id, slug and test flag cannot change.';
  end if;

  if new.status <> old.status then
    if not ((old.status = 'DRAFT' and new.status = 'OPEN')
         or (old.status = 'OPEN' and new.status = 'CLOSED')
         or (old.status = 'CLOSED' and new.status = 'REVEALED')) then
      raise exception using errcode = 'P0001', message = 'INVALID_TRANSITION',
        detail = format('Event cannot move from %s to %s.', old.status, new.status);
    end if;
  end if;

  if old.status <> 'DRAFT' and (
       new.allowlist_required is distinct from old.allowlist_required
    or new.max_ballots is distinct from old.max_ballots
    or new.usn_pattern is distinct from old.usn_pattern
    or new.faculty_id_pattern is distinct from old.faculty_id_pattern) then
    raise exception using errcode = 'P0001', message = 'EVENT_SETTINGS_LOCKED',
      detail = 'Voting rules cannot change after voting opens.';
  end if;

  return new;
end;
$$;

create trigger events_enforce_rules before update on public.events
  for each row execute function private.enforce_event_rules();

create or replace function private.prevent_event_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not (old.is_test and private.is_purging()) then
    raise exception using errcode = 'P0001', message = 'EVENT_DELETE_FORBIDDEN',
      detail = 'Only test events can be deleted, via purge.';
  end if;
  return old;
end;
$$;

create trigger events_prevent_delete before delete on public.events
  for each row execute function private.prevent_event_delete();

-- -----------------------------------------------------------------------------
-- Categories and participants are locked once voting opens.
-- -----------------------------------------------------------------------------
create or replace function private.enforce_candidate_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event_id uuid := coalesce(new.event_id, old.event_id);
  v_status public.event_status;
  v_is_test boolean;
begin
  select e.status, e.is_test into v_status, v_is_test
  from public.events e where e.id = v_event_id;

  if tg_op = 'DELETE' and v_is_test and private.is_purging() then
    return old;
  end if;

  if v_status is distinct from 'DRAFT' then
    raise exception using errcode = 'P0001', message = 'CANDIDATES_LOCKED',
      detail = 'Categories and participants are locked once voting opens.';
  end if;

  if tg_op = 'UPDATE' then
    if new.id <> old.id or new.event_id <> old.event_id or new.code <> old.code then
      raise exception using errcode = 'P0001', message = 'CANDIDATE_IMMUTABLE_FIELD',
        detail = 'Identifiers and codes cannot change.';
    end if;
    if tg_table_name = 'participants' and new.category_id <> old.category_id then
      raise exception using errcode = 'P0001', message = 'CANDIDATE_IMMUTABLE_FIELD',
        detail = 'A participant cannot move to another category.';
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

create trigger categories_enforce_lock before insert or update or delete on public.categories
  for each row execute function private.enforce_candidate_lock();
create trigger participants_enforce_lock before insert or update or delete on public.participants
  for each row execute function private.enforce_candidate_lock();

-- -----------------------------------------------------------------------------
-- Ballots and votes are immutable. Inserts are only legitimate while the event
-- is OPEN (cast_ballot checks this; the trigger is a second line of defence).
-- -----------------------------------------------------------------------------
create or replace function private.enforce_ballot_immutability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.event_status;
  v_is_test boolean;
begin
  select e.status, e.is_test into v_status, v_is_test
  from public.events e where e.id = coalesce(new.event_id, old.event_id);

  if tg_op = 'INSERT' then
    if v_status is distinct from 'OPEN' then
      raise exception using errcode = 'P0001', message = 'EVENT_NOT_OPEN',
        detail = 'Ballots can only be recorded while the event is OPEN.';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' and v_is_test and private.is_purging() then
    return old;
  end if;

  raise exception using errcode = 'P0001', message = 'BALLOT_IMMUTABLE',
    detail = 'Ballots and votes cannot be modified or deleted.';
end;
$$;

create trigger ballots_immutable before insert or update or delete on public.ballots
  for each row execute function private.enforce_ballot_immutability();
create trigger votes_immutable before insert or update or delete on public.votes
  for each row execute function private.enforce_ballot_immutability();

-- A committed ballot must contain exactly one vote for every category of its
-- event. Checked at COMMIT so the ballot and its votes can be inserted in any
-- order inside the transaction, but a partial ballot can never be committed.
create or replace function private.enforce_ballot_complete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ballot_id uuid;
  v_event_id uuid;
  v_votes integer;
  v_categories integer;
  v_distinct integer;
begin
  if tg_table_name = 'ballots' then
    v_ballot_id := new.id;
  else
    v_ballot_id := new.ballot_id;
  end if;

  select b.event_id into v_event_id from public.ballots b where b.id = v_ballot_id;
  if v_event_id is null then
    raise exception using errcode = '23514', message = 'BALLOT_INCOMPLETE',
      detail = 'Vote rows reference a missing ballot.';
  end if;

  select count(*), count(distinct v.category_id) into v_votes, v_distinct
  from public.votes v where v.ballot_id = v_ballot_id;
  select count(*) into v_categories from public.categories c where c.event_id = v_event_id;

  if v_categories = 0 or v_votes <> v_categories or v_distinct <> v_categories then
    raise exception using errcode = '23514', message = 'BALLOT_INCOMPLETE',
      detail = format('Ballot has %s of %s required selections.', v_votes, v_categories);
  end if;

  return null;
end;
$$;

create constraint trigger ballots_complete
  after insert on public.ballots
  deferrable initially deferred
  for each row execute function private.enforce_ballot_complete();
create constraint trigger votes_complete
  after insert on public.votes
  deferrable initially deferred
  for each row execute function private.enforce_ballot_complete();

-- -----------------------------------------------------------------------------
-- Voter identities: once an identity has voted it is frozen.
-- -----------------------------------------------------------------------------
create or replace function private.protect_voter()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.has_voted and not private.is_purging() then
      raise exception using errcode = 'P0001', message = 'VOTER_LOCKED',
        detail = 'An identity that has voted cannot be deleted.';
    end if;
    return old;
  end if;

  if new.id <> old.id or new.event_id <> old.event_id then
    raise exception using errcode = 'P0001', message = 'VOTER_IMMUTABLE_FIELD';
  end if;

  if old.has_voted then
    raise exception using errcode = 'P0001', message = 'VOTER_LOCKED',
      detail = 'An identity that has voted cannot be modified.';
  end if;

  return new;
end;
$$;

create trigger voters_protect before update or delete on public.voters
  for each row execute function private.protect_voter();

-- -----------------------------------------------------------------------------
-- Voting codes: USED and REVOKED are terminal states; the hash never changes.
-- -----------------------------------------------------------------------------
create or replace function private.protect_voter_code()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not private.is_purging() then
      raise exception using errcode = 'P0001', message = 'CODE_DELETE_FORBIDDEN',
        detail = 'Voting codes are revoked, never deleted.';
    end if;
    return old;
  end if;

  if new.id <> old.id or new.event_id <> old.event_id or new.code_hash <> old.code_hash or new.serial <> old.serial then
    raise exception using errcode = 'P0001', message = 'CODE_IMMUTABLE_FIELD';
  end if;

  if old.status <> 'ACTIVE' then
    -- Allow only bookkeeping on terminal rows: linking a replacement and the
    -- automatic un-assignment when an unvoted identity is removed.
    if new.status <> old.status
       or new.used_by_voter_id is distinct from old.used_by_voter_id
       or new.used_at is distinct from old.used_at
       or new.code_ciphertext is distinct from old.code_ciphertext then
      raise exception using errcode = 'P0001', message = 'CODE_FINALISED',
        detail = 'Used or revoked codes cannot change state.';
    end if;
    if old.status = 'USED' and new.assigned_voter_id is distinct from old.assigned_voter_id then
      raise exception using errcode = 'P0001', message = 'CODE_FINALISED';
    end if;
  end if;

  return new;
end;
$$;

create trigger voter_codes_protect before update or delete on public.voter_codes
  for each row execute function private.protect_voter_code();

-- -----------------------------------------------------------------------------
-- Audit log is append-only.
-- -----------------------------------------------------------------------------
create or replace function private.prevent_audit_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = 'AUDIT_LOG_APPEND_ONLY';
end;
$$;

create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function private.prevent_audit_mutation();
create trigger audit_logs_no_truncate before truncate on public.audit_logs
  for each statement execute function private.prevent_audit_mutation();
