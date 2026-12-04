-- =============================================================================
-- Demo reset
--
-- public.admin_reset_event(event_id, 'RESET') returns an event to DRAFT and
-- erases its voting activity so the same identities can vote again:
--   * deletes all ballots and votes
--   * deletes used voting codes (their plaintext is gone and cannot be re-issued)
--   * deletes self-registered voters; imported (allowlist) voters stay but are
--     marked as not voted
--   * resets the ballot counter, clears opened/closed/revealed timestamps
--   * clears rate-limit windows
-- Kept: candidates (names, photos), settings, unused codes, the audit log.
--
-- The integrity triggers stay in force at all other times. They only make an
-- exception while this function runs, signalled by the transaction-local
-- setting app.resetting_event = <event id>, and only for that event.
-- =============================================================================

create or replace function private.is_resetting(p_event_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_event_id is not null
     and coalesce(current_setting('app.resetting_event', true), '') = p_event_id::text;
$$;

-- -----------------------------------------------------------------------------
-- Trigger exceptions for the event being reset (bodies otherwise unchanged)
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

  -- Demo reset may move the event back to DRAFT.
  if private.is_resetting(old.id) then
    return new;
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
    or new.codes_required is distinct from old.codes_required
    or new.max_ballots is distinct from old.max_ballots
    or new.usn_pattern is distinct from old.usn_pattern
    or new.faculty_id_pattern is distinct from old.faculty_id_pattern) then
    raise exception using errcode = 'P0001', message = 'EVENT_SETTINGS_LOCKED',
      detail = 'Voting rules cannot change after voting opens.';
  end if;

  return new;
end;
$$;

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

  if tg_op = 'DELETE'
     and ((v_is_test and private.is_purging()) or private.is_resetting(old.event_id)) then
    return old;
  end if;

  raise exception using errcode = 'P0001', message = 'BALLOT_IMMUTABLE',
    detail = 'Ballots and votes cannot be modified or deleted.';
end;
$$;

create or replace function private.protect_voter()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.has_voted and not private.is_purging() and not private.is_resetting(old.event_id) then
      raise exception using errcode = 'P0001', message = 'VOTER_LOCKED',
        detail = 'An identity that has voted cannot be deleted.';
    end if;
    return old;
  end if;

  if new.id <> old.id or new.event_id <> old.event_id then
    raise exception using errcode = 'P0001', message = 'VOTER_IMMUTABLE_FIELD';
  end if;

  if old.has_voted and not private.is_resetting(old.event_id) then
    raise exception using errcode = 'P0001', message = 'VOTER_LOCKED',
      detail = 'An identity that has voted cannot be modified.';
  end if;

  return new;
end;
$$;

create or replace function private.protect_voter_code()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not private.is_purging() and not private.is_resetting(old.event_id) then
      raise exception using errcode = 'P0001', message = 'CODE_DELETE_FORBIDDEN',
        detail = 'Voting codes are revoked, never deleted.';
    end if;
    return old;
  end if;

  if new.id <> old.id or new.event_id <> old.event_id or new.code_hash <> old.code_hash or new.serial <> old.serial then
    raise exception using errcode = 'P0001', message = 'CODE_IMMUTABLE_FIELD';
  end if;

  if old.status <> 'ACTIVE' then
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

-- -----------------------------------------------------------------------------
-- The reset itself (admin allowlist + typed confirmation; audited)
-- -----------------------------------------------------------------------------
create or replace function public.admin_reset_event(p_event_id uuid, p_confirm text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_event public.events%rowtype;
  v_ballots integer;
  v_votes integer;
  v_codes integer;
  v_self_registered integer;
  v_reset_voters integer;
begin
  select * into v_admin from private.require_admin();

  if p_confirm is distinct from 'RESET' then
    perform private.raise_error('INVALID_INPUT', 'Type RESET to confirm.');
  end if;

  -- Exclusive lock: waits for in-flight ballots and blocks new ones until done.
  v_event := private.get_event_for_update(p_event_id);

  perform set_config('app.resetting_event', p_event_id::text, true);

  delete from public.votes v where v.event_id = p_event_id;
  get diagnostics v_votes = row_count;
  delete from public.ballots b where b.event_id = p_event_id;
  get diagnostics v_ballots = row_count;

  delete from public.voter_codes c where c.event_id = p_event_id and c.status = 'USED';
  get diagnostics v_codes = row_count;

  delete from public.voters v where v.event_id = p_event_id and v.source = 'SELF_REGISTERED';
  get diagnostics v_self_registered = row_count;

  update public.voters v
     set has_voted = false, voted_at = null, submission_key = null, confirmation_code = null
   where v.event_id = p_event_id and v.has_voted;
  get diagnostics v_reset_voters = row_count;

  update public.event_counters ec set ballots_cast = 0 where ec.event_id = p_event_id;

  update public.events e
     set status = 'DRAFT', opened_at = null, closed_at = null, revealed_at = null
   where e.id = p_event_id;

  -- Rate-limit keys are HMACs and not tied to an event; clear them so repeat
  -- demos are not throttled. (Explicit WHERE: Supabase's pg-safeupdate rejects
  -- DELETE statements without one.)
  delete from public.rate_limits rl where rl.window_start is not null;

  perform set_config('app.resetting_event', '', true);

  perform private.audit(p_event_id, v_admin.admin_user_id, v_admin.admin_email, 'event.reset',
    'event', p_event_id::text,
    jsonb_build_object('previous_status', v_event.status, 'ballots_deleted', v_ballots,
                       'votes_deleted', v_votes, 'used_codes_deleted', v_codes,
                       'self_registered_voters_deleted', v_self_registered,
                       'voters_reset', v_reset_voters));

  return jsonb_build_object(
    'ok', true,
    'previous_status', v_event.status,
    'ballots_deleted', v_ballots,
    'votes_deleted', v_votes,
    'used_codes_deleted', v_codes,
    'self_registered_voters_deleted', v_self_registered,
    'voters_reset', v_reset_voters);
end;
$$;

-- Deny by default, then grant only the admin entry point.
revoke all on function private.is_resetting(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_reset_event(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.admin_reset_event(uuid, text) to authenticated;
