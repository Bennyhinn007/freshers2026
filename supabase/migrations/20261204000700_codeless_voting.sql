-- =============================================================================
-- Code-less voting for FORTIS 2026
--
-- * events.codes_required (default false): when false, voters identify
--   themselves with name + USN only (faculty: name only). Voting codes keep
--   working for events that set codes_required = true.
-- * Faculty are identified by their normalised full name. The public API sends
--   "." in the USN field for faculty; it normalises to an empty identity, which
--   private.derive_identity() replaces with the normalised name.
-- * Student semester becomes optional.
-- * Integrity is unchanged: one ballot per identity (unique constraint +
--   identity lock), exactly one vote per category, equal weight, atomic.
-- =============================================================================

alter table public.events add column codes_required boolean not null default false;

-- Event rules: codes_required is a voting rule and locks once voting opens.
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

-- Faculty identities derived from names can be longer than a typical ID.
alter table public.voters drop constraint voters_identity_format;
alter table public.voters add constraint voters_identity_format check (identity_number ~ '^[A-Z0-9]{2,120}$');
alter table public.voters drop constraint voters_semester_by_type;
alter table public.voters add constraint voters_semester_by_type check (
  (voter_type = 'STUDENT' and (semester is null or semester between 1 and 8))
  or (voter_type = 'FACULTY' and semester is null)
);

alter table public.events alter column faculty_id_pattern set default '^[A-Z0-9]{2,120}$';
update public.events set faculty_id_pattern = '^[A-Z0-9]{2,120}$'
 where status = 'DRAFT' and faculty_id_pattern = '^[A-Z0-9]{3,20}$';
update public.events set name = 'FORTIS 2026 ' || chr(8211) || ' The Grand Freshers'
 where slug = 'freshers-2026' and status = 'DRAFT';

-- -----------------------------------------------------------------------------
-- Identity derivation
-- -----------------------------------------------------------------------------
create or replace function private.derive_identity(p_voter_type text, p_full_name text, p_identity text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_voter_type = 'FACULTY' and private.normalize_identity(p_identity) = ''
      then private.normalize_identity(p_full_name)
    else private.normalize_identity(p_identity)
  end;
$$;

-- -----------------------------------------------------------------------------
-- Event creation (adds p_codes_required)
-- -----------------------------------------------------------------------------
drop function private.create_event(text, text, text, text, boolean, boolean, integer);

create or replace function private.create_event(
  p_slug text,
  p_name text,
  p_college text,
  p_department text,
  p_is_test boolean,
  p_allowlist_required boolean,
  p_max_ballots integer,
  p_codes_required boolean default false
)
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_event_id uuid;
  v_category record;
  v_category_id uuid;
  i integer;
begin
  insert into public.events (slug, name, college, department, is_test, allowlist_required, max_ballots, codes_required)
  values (p_slug, p_name, coalesce(p_college, ''), coalesce(p_department, ''), p_is_test,
          coalesce(p_allowlist_required, true), coalesce(p_max_ballots, 180), coalesce(p_codes_required, false))
  returning id into v_event_id;

  insert into public.event_counters (event_id) values (v_event_id);

  for v_category in
    select * from (values
      ('5M', '5th Semester Mr. Fresher', 5, 1),
      ('5F', '5th Semester Miss Fresher', 5, 2),
      ('3M', '3rd Semester Mr. Fresher', 3, 3),
      ('3F', '3rd Semester Miss Fresher', 3, 4)
    ) as t(code, name, semester, display_order)
  loop
    insert into public.categories (event_id, code, name, semester, display_order)
    values (v_event_id, v_category.code, v_category.name, v_category.semester, v_category.display_order)
    returning id into v_category_id;

    for i in 1..3 loop
      insert into public.participants (event_id, category_id, code, display_name, display_order)
      values (v_event_id, v_category_id, v_category.code || i, v_category.code || i, i);
    end loop;
  end loop;

  return v_event_id;
end;
$$;

drop function public.service_create_test_event(text, boolean, integer);

create or replace function public.service_create_test_event(
  p_slug text,
  p_allowlist_required boolean default true,
  p_max_ballots integer default 180,
  p_codes_required boolean default true
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_slug is null or p_slug !~ '^test-[a-z0-9-]{3,58}$' then
    perform private.raise_error('INVALID_INPUT', 'Test event slugs must start with "test-".');
  end if;
  v_id := private.create_event(p_slug, 'Test event ' || p_slug, 'Test College', 'Test Department',
                               true, p_allowlist_required, p_max_ballots, p_codes_required);
  perform private.audit(v_id, null, null, 'test.event_created', 'event', v_id::text, jsonb_build_object('slug', p_slug));
  return v_id;
end;
$$;

grant execute on function public.service_create_test_event(text, boolean, integer, boolean) to service_role;

-- -----------------------------------------------------------------------------
-- Voter evaluation (codes optional)
-- -----------------------------------------------------------------------------
create or replace function private.evaluate_voter(
  p_event public.events,
  p_voter_type text,
  p_full_name text,
  p_identity text,
  p_semester integer,
  p_code_hash text,
  p_idempotency_key uuid,
  p_lock boolean,
  out out_error text,
  out out_replay jsonb,
  out out_voter_type public.voter_type,
  out out_identity text,
  out out_full_name text,
  out out_semester smallint,
  out out_voter_id uuid,
  out out_code_id uuid
)
language plpgsql
set search_path = ''
as $$
declare
  v_voter public.voters%rowtype;
  v_code public.voter_codes%rowtype;
begin
  if p_voter_type is null or p_voter_type not in ('STUDENT', 'FACULTY') then
    out_error := 'INVALID_VOTER_TYPE';
    return;
  end if;
  out_voter_type := p_voter_type::public.voter_type;
  out_full_name := private.normalize_person_name(p_full_name);
  out_identity := private.derive_identity(p_voter_type, out_full_name, p_identity);

  if char_length(out_full_name) < 2 or char_length(out_full_name) > 120 then
    out_error := 'INVALID_NAME';
    return;
  end if;

  if out_voter_type = 'STUDENT' then
    if out_identity !~ '^[A-Z0-9]{2,120}$' or out_identity !~ p_event.usn_pattern then
      out_error := 'INVALID_USN';
      return;
    end if;
    if p_semester is not null then
      if p_semester < 1 or p_semester > 8 then
        out_error := 'INVALID_SEMESTER';
        return;
      end if;
      out_semester := p_semester::smallint;
    end if;
  else
    if out_identity !~ '^[A-Z0-9]{2,120}$' or out_identity !~ p_event.faculty_id_pattern then
      out_error := 'INVALID_FACULTY_ID';
      return;
    end if;
    out_semester := null;
  end if;

  if p_event.codes_required and (p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$') then
    out_error := 'INVALID_CODE';
    return;
  end if;

  if p_lock then
    perform pg_advisory_xact_lock(hashtextextended('voter:' || p_event.id::text || ':' || out_identity, 0));
    select * into v_voter from public.voters v
      where v.event_id = p_event.id and v.identity_number = out_identity
      for update;
    if p_event.codes_required then
      select * into v_code from public.voter_codes c where c.code_hash = p_code_hash for update;
    end if;
  else
    select * into v_voter from public.voters v
      where v.event_id = p_event.id and v.identity_number = out_identity;
    if p_event.codes_required then
      select * into v_code from public.voter_codes c where c.code_hash = p_code_hash;
    end if;
  end if;

  if p_event.codes_required
     and (v_code.id is null or v_code.event_id <> p_event.id or v_code.status = 'REVOKED') then
    out_error := 'INVALID_CODE';
    return;
  end if;

  if v_voter.id is not null and v_voter.has_voted then
    if p_idempotency_key is not null
       and v_voter.submission_key = p_idempotency_key
       and (not p_event.codes_required or v_code.used_by_voter_id = v_voter.id) then
      out_replay := jsonb_build_object(
        'ok', true,
        'status', 'ALREADY_RECORDED',
        'confirmation', v_voter.confirmation_code,
        'submitted_at', v_voter.voted_at);
      return;
    end if;
    out_error := 'ALREADY_VOTED';
    return;
  end if;

  if v_voter.id is null then
    if p_event.allowlist_required then
      out_error := 'NOT_ELIGIBLE';
      return;
    end if;
  else
    if v_voter.voter_type <> out_voter_type
       or (out_voter_type = 'STUDENT' and out_semester is not null
           and v_voter.semester is distinct from out_semester) then
      out_error := 'IDENTITY_MISMATCH';
      return;
    end if;
  end if;

  if p_event.codes_required then
    if v_code.status = 'USED' then
      out_error := 'CODE_ALREADY_USED';
      return;
    end if;
    if v_code.assigned_voter_id is not null
       and (v_voter.id is null or v_code.assigned_voter_id <> v_voter.id) then
      out_error := 'CODE_NOT_FOR_IDENTITY';
      return;
    end if;
  end if;

  out_voter_id := v_voter.id;
  out_code_id := v_code.id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Replay lookup after closing (codes optional)
-- -----------------------------------------------------------------------------
create or replace function private.find_replay(
  p_event public.events,
  p_voter_type text,
  p_full_name text,
  p_identity text,
  p_code_hash text,
  p_idempotency_key uuid
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'ok', true,
           'status', 'ALREADY_RECORDED',
           'confirmation', v.confirmation_code,
           'submitted_at', v.voted_at)
  from public.voters v
  where p_idempotency_key is not null
    and v.event_id = p_event.id
    and v.identity_number = private.derive_identity(p_voter_type, private.normalize_person_name(p_full_name), p_identity)
    and v.has_voted
    and v.submission_key = p_idempotency_key
    and (not p_event.codes_required
         or exists (select 1 from public.voter_codes c
                    where c.used_by_voter_id = v.id and c.code_hash = p_code_hash))
  limit 1;
$$;

drop function private.find_replay(uuid, text, text, uuid);

-- -----------------------------------------------------------------------------
-- cast_ballot (codes optional)
-- -----------------------------------------------------------------------------
create or replace function public.cast_ballot(
  p_event_slug text,
  p_voter_type text,
  p_full_name text,
  p_identity text,
  p_semester integer,
  p_code_hash text,
  p_participant_ids uuid[],
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '8s'
as $$
declare
  v_event public.events%rowtype;
  v_eval record;
  v_replay jsonb;
  v_category_count integer;
  v_distinct_ids integer;
  v_valid_count integer;
  v_valid_categories integer;
  v_ballot_id uuid;
  v_vote_rows integer;
  v_voter_id uuid;
  v_confirmation text;
  v_now timestamptz := now();
begin
  select * into v_event from public.events e where e.slug = p_event_slug for share;
  if not found then
    return private.vote_error('EVENT_NOT_FOUND');
  end if;
  if v_event.status <> 'OPEN' then
    v_replay := private.find_replay(v_event, p_voter_type, p_full_name, p_identity, p_code_hash, p_idempotency_key);
    if v_replay is not null then
      return v_replay;
    end if;
    return private.vote_error('EVENT_NOT_OPEN');
  end if;

  select * into v_eval from private.evaluate_voter(
    v_event, p_voter_type, p_full_name, p_identity, p_semester, p_code_hash, p_idempotency_key, true);

  if v_eval.out_replay is not null then
    return v_eval.out_replay;
  end if;
  if v_eval.out_error is not null then
    return private.vote_error(v_eval.out_error);
  end if;

  select count(*) into v_category_count from public.categories c where c.event_id = v_event.id;

  if v_category_count = 0
     or p_participant_ids is null
     or cardinality(p_participant_ids) <> v_category_count
     or array_position(p_participant_ids, null) is not null then
    return private.vote_error('INVALID_BALLOT');
  end if;

  select count(distinct x) into v_distinct_ids from unnest(p_participant_ids) as x;
  select count(*), count(distinct p.category_id)
    into v_valid_count, v_valid_categories
  from public.participants p
  where p.event_id = v_event.id and p.id = any (p_participant_ids);

  if v_distinct_ids <> v_category_count
     or v_valid_count <> v_category_count
     or v_valid_categories <> v_category_count then
    return private.vote_error('INVALID_BALLOT');
  end if;

  update public.event_counters ec
     set ballots_cast = ec.ballots_cast + 1
   where ec.event_id = v_event.id
     and ec.ballots_cast < v_event.max_ballots;
  if not found then
    return private.vote_error('BALLOT_LIMIT_REACHED');
  end if;

  insert into public.ballots (event_id) values (v_event.id) returning id into v_ballot_id;

  insert into public.votes (ballot_id, event_id, category_id, participant_id)
  select v_ballot_id, v_event.id, p.category_id, p.id
  from public.participants p
  where p.event_id = v_event.id and p.id = any (p_participant_ids);
  get diagnostics v_vote_rows = row_count;
  if v_vote_rows <> v_category_count then
    raise exception using errcode = 'P0001', message = 'BALLOT_INCOMPLETE';
  end if;

  v_confirmation := private.new_confirmation_code();
  if v_eval.out_voter_id is null then
    insert into public.voters (
      event_id, voter_type, identity_number, full_name, semester, source,
      has_voted, voted_at, submission_key, confirmation_code)
    values (
      v_event.id, v_eval.out_voter_type, v_eval.out_identity, v_eval.out_full_name, v_eval.out_semester,
      'SELF_REGISTERED', true, v_now, p_idempotency_key, v_confirmation)
    returning id into v_voter_id;
  else
    update public.voters v
       set has_voted = true,
           voted_at = v_now,
           submission_key = p_idempotency_key,
           confirmation_code = v_confirmation
     where v.id = v_eval.out_voter_id and not v.has_voted;
    if not found then
      raise exception using errcode = 'P0001', message = 'CONCURRENT_VOTE_CONFLICT';
    end if;
    v_voter_id := v_eval.out_voter_id;
  end if;

  if v_eval.out_code_id is not null then
    update public.voter_codes c
       set status = 'USED',
           used_by_voter_id = v_voter_id,
           used_at = v_now,
           code_ciphertext = null
     where c.id = v_eval.out_code_id and c.status = 'ACTIVE';
    if not found then
      raise exception using errcode = 'P0001', message = 'CONCURRENT_CODE_CONFLICT';
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'status', 'RECORDED',
    'confirmation', v_confirmation,
    'submitted_at', v_now);
end;
$$;

-- -----------------------------------------------------------------------------
-- Event transitions: codes only needed when the event requires them
-- -----------------------------------------------------------------------------
create or replace function private.transition_event(
  p_event_id uuid,
  p_to_status text,
  p_actor_id uuid,
  p_actor_email text
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_event public.events%rowtype;
  v_to public.event_status;
  v_ballots integer;
begin
  if p_to_status is null or p_to_status not in ('OPEN', 'CLOSED', 'REVEALED') then
    perform private.raise_error('INVALID_TRANSITION', 'Unknown target state.');
  end if;
  v_to := p_to_status::public.event_status;

  v_event := private.get_event_for_update(p_event_id);

  if v_event.status = v_to then
    return jsonb_build_object('ok', true, 'status', v_event.status, 'changed', false);
  end if;

  if not ((v_event.status = 'DRAFT' and v_to = 'OPEN')
       or (v_event.status = 'OPEN' and v_to = 'CLOSED')
       or (v_event.status = 'CLOSED' and v_to = 'REVEALED')) then
    perform private.raise_error('INVALID_TRANSITION',
      format('Event cannot move from %s to %s.', v_event.status, v_to));
  end if;

  if v_to = 'OPEN' then
    if not exists (select 1 from public.categories c where c.event_id = p_event_id) then
      perform private.raise_error('NOT_READY', 'The event has no categories.');
    end if;
    if exists (
      select 1 from public.categories c
      where c.event_id = p_event_id
        and (select count(*) from public.participants p where p.category_id = c.id) < 2) then
      perform private.raise_error('NOT_READY', 'Every category needs at least two participants.');
    end if;
    if v_event.allowlist_required
       and not exists (select 1 from public.voters v where v.event_id = p_event_id) then
      perform private.raise_error('NOT_READY', 'Allowlist verification is enabled but no eligible voters are imported.');
    end if;
    if v_event.codes_required
       and not exists (select 1 from public.voter_codes c where c.event_id = p_event_id and c.status = 'ACTIVE') then
      perform private.raise_error('NOT_READY', 'Generate voting codes before opening voting.');
    end if;
    update public.events e set status = 'OPEN', opened_at = now() where e.id = p_event_id;
  elsif v_to = 'CLOSED' then
    update public.events e set status = 'CLOSED', closed_at = now() where e.id = p_event_id;
  else
    update public.events e set status = 'REVEALED', revealed_at = now() where e.id = p_event_id;
  end if;

  select ec.ballots_cast into v_ballots from public.event_counters ec where ec.event_id = p_event_id;

  perform private.audit(p_event_id, p_actor_id, p_actor_email,
    case v_to when 'OPEN' then 'event.opened' when 'CLOSED' then 'event.closed' else 'event.revealed' end,
    'event', p_event_id::text,
    jsonb_build_object('from', v_event.status, 'to', v_to, 'ballots_cast', v_ballots));

  return jsonb_build_object('ok', true, 'status', v_to, 'changed', true, 'ballots_cast', v_ballots);
end;
$$;

-- -----------------------------------------------------------------------------
-- Voter import: faculty identity derived from name, semester optional
-- -----------------------------------------------------------------------------
create or replace function private.import_voters(
  p_event_id uuid,
  p_rows jsonb,
  p_actor_id uuid,
  p_actor_email text
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_event public.events%rowtype;
  v_row jsonb;
  v_index integer := 0;
  v_row_no integer;
  v_type_text text;
  v_type public.voter_type;
  v_identity text;
  v_name text;
  v_semester_text text;
  v_semester smallint;
  v_existing public.voters%rowtype;
  v_seen jsonb := '{}'::jsonb;
  v_errors jsonb := '[]'::jsonb;
  v_error_count integer := 0;
  v_inserted integer := 0;
  v_updated integer := 0;
  v_unchanged integer := 0;
  v_error text;
begin
  select * into v_event from public.events e where e.id = p_event_id for share;
  if not found then
    perform private.raise_error('EVENT_NOT_FOUND', 'Event not found.');
  end if;
  if v_event.status in ('CLOSED', 'REVEALED') then
    perform private.raise_error('EVENT_LOCKED', 'Voters cannot be imported after voting closes.');
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    perform private.raise_error('INVALID_INPUT', 'Rows must be a JSON array.');
  end if;
  if jsonb_array_length(p_rows) > 5000 then
    perform private.raise_error('INVALID_INPUT', 'At most 5000 rows per import.');
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_index := v_index + 1;
    v_error := null;
    v_row_no := case when (v_row ->> 'row') ~ '^[0-9]{1,7}$' then (v_row ->> 'row')::integer else v_index end;
    v_type_text := upper(btrim(coalesce(v_row ->> 'voter_type', '')));
    v_name := private.normalize_person_name(v_row ->> 'full_name');
    v_identity := private.derive_identity(v_type_text, v_name, v_row ->> 'identity_number');
    v_semester_text := btrim(coalesce(v_row ->> 'semester', ''));
    v_semester := null;

    if v_type_text not in ('STUDENT', 'FACULTY') then
      v_error := 'INVALID_VOTER_TYPE';
    elsif char_length(v_name) < 2 or char_length(v_name) > 120 then
      v_error := 'INVALID_NAME';
    elsif v_type_text = 'STUDENT' and (v_identity !~ '^[A-Z0-9]{2,120}$' or v_identity !~ v_event.usn_pattern) then
      v_error := 'INVALID_USN';
    elsif v_type_text = 'FACULTY' and (v_identity !~ '^[A-Z0-9]{2,120}$' or v_identity !~ v_event.faculty_id_pattern) then
      v_error := 'INVALID_FACULTY_ID';
    elsif v_type_text = 'STUDENT' and v_semester_text <> '' and v_semester_text !~ '^[1-8]$' then
      v_error := 'INVALID_SEMESTER';
    elsif v_seen ? v_identity then
      v_error := 'DUPLICATE_IN_FILE';
    end if;

    if v_error is not null then
      v_error_count := v_error_count + 1;
      if jsonb_array_length(v_errors) < 200 then
        v_errors := v_errors || jsonb_build_array(jsonb_build_object('row', v_row_no, 'error', v_error));
      end if;
      continue;
    end if;

    v_seen := v_seen || jsonb_build_object(v_identity, true);
    v_type := v_type_text::public.voter_type;
    if v_type = 'STUDENT' and v_semester_text <> '' then
      v_semester := v_semester_text::smallint;
    end if;

    select * into v_existing from public.voters v
      where v.event_id = p_event_id and v.identity_number = v_identity
      for update;

    if not found then
      insert into public.voters (event_id, voter_type, identity_number, full_name, semester, source)
      values (p_event_id, v_type, v_identity, v_name, v_semester, 'ALLOWLIST');
      v_inserted := v_inserted + 1;
    elsif v_existing.voter_type = v_type
          and v_existing.full_name = v_name
          and v_existing.semester is not distinct from v_semester then
      v_unchanged := v_unchanged + 1;
    elsif v_existing.has_voted then
      v_error_count := v_error_count + 1;
      if jsonb_array_length(v_errors) < 200 then
        v_errors := v_errors || jsonb_build_array(jsonb_build_object('row', v_row_no, 'error', 'ALREADY_VOTED_LOCKED'));
      end if;
    else
      update public.voters v
         set voter_type = v_type, full_name = v_name, semester = v_semester, source = 'ALLOWLIST'
       where v.id = v_existing.id;
      v_updated := v_updated + 1;
    end if;
  end loop;

  perform private.audit(p_event_id, p_actor_id, p_actor_email, 'voters.imported', 'event', p_event_id::text,
    jsonb_build_object('rows', v_index, 'inserted', v_inserted, 'updated', v_updated,
                       'unchanged', v_unchanged, 'errors', v_error_count));

  return jsonb_build_object(
    'rows', v_index,
    'inserted', v_inserted,
    'updated', v_updated,
    'unchanged', v_unchanged,
    'error_count', v_error_count,
    'errors', v_errors);
end;
$$;

-- -----------------------------------------------------------------------------
-- Integrity report: codes_used only has to match when codes are required
-- -----------------------------------------------------------------------------
create or replace function private.integrity_report(p_event_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with s as (
    select
      (select count(*) from public.ballots b where b.event_id = p_event_id)::integer as ballots,
      (select count(*) from public.votes v where v.event_id = p_event_id)::integer as votes,
      (select count(*) from public.categories c where c.event_id = p_event_id)::integer as categories,
      (select ec.ballots_cast from public.event_counters ec where ec.event_id = p_event_id) as counter,
      (select count(*) from public.voters v where v.event_id = p_event_id and v.has_voted)::integer as voters_voted,
      (select count(*) from public.voter_codes c where c.event_id = p_event_id and c.status = 'USED')::integer as codes_used,
      (select e.codes_required from public.events e where e.id = p_event_id) as codes_required,
      (select count(*) from (
         select b.id from public.ballots b
         left join public.votes v on v.ballot_id = b.id
         where b.event_id = p_event_id
         group by b.id
         having count(v.id) <> (select count(*) from public.categories c where c.event_id = p_event_id)
       ) x)::integer as incomplete_ballots
  )
  select jsonb_build_object(
    'ballots', s.ballots,
    'votes', s.votes,
    'categories', s.categories,
    'expected_votes', s.ballots * s.categories,
    'counter', s.counter,
    'voters_voted', s.voters_voted,
    'codes_used', s.codes_used,
    'incomplete_ballots', s.incomplete_ballots,
    'consistent', s.ballots = s.counter and s.ballots = s.voters_voted
                  and (not coalesce(s.codes_required, false) or s.ballots = s.codes_used)
                  and s.votes = s.ballots * s.categories and s.incomplete_ballots = 0)
  from s;
$$;

-- -----------------------------------------------------------------------------
-- Public event payload: expose codes_required
-- -----------------------------------------------------------------------------
create or replace function public.get_public_event(p_event_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'event', jsonb_build_object(
      'id', e.id,
      'slug', e.slug,
      'name', e.name,
      'college', e.college,
      'department', e.department,
      'status', e.status,
      'is_test', e.is_test,
      'allowlist_required', e.allowlist_required,
      'codes_required', e.codes_required,
      'max_ballots', e.max_ballots,
      'usn_pattern', e.usn_pattern,
      'faculty_id_pattern', e.faculty_id_pattern,
      'opened_at', e.opened_at,
      'closed_at', e.closed_at,
      'revealed_at', e.revealed_at),
    'ballots_cast', coalesce(ec.ballots_cast, 0),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id,
               'code', c.code,
               'name', c.name,
               'semester', c.semester,
               'display_order', c.display_order,
               'participants', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'id', p.id,
                          'code', p.code,
                          'display_name', p.display_name,
                          'photo_path', p.photo_path,
                          'display_order', p.display_order)
                        order by p.display_order)
                 from public.participants p where p.category_id = c.id), '[]'::jsonb))
             order by c.display_order)
      from public.categories c where c.event_id = e.id), '[]'::jsonb))
  from public.events e
  left join public.event_counters ec on ec.event_id = e.id
  where e.slug = p_event_slug;
$$;

-- -----------------------------------------------------------------------------
-- Admin: dashboard (participation base without codes) and settings
-- -----------------------------------------------------------------------------
create or replace function public.admin_get_dashboard(p_event_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_event public.events%rowtype;
  v_voters integer;
  v_voted integer;
  v_students integer;
  v_faculty integer;
  v_codes jsonb;
  v_ballots integer;
  v_base integer;
  v_base_source text;
begin
  select * into v_admin from private.require_admin();

  select * into v_event from public.events e where e.slug = p_event_slug;
  if not found then
    perform private.raise_error('EVENT_NOT_FOUND', 'Event not found.');
  end if;

  select count(*), count(*) filter (where v.has_voted),
         count(*) filter (where v.voter_type = 'STUDENT'), count(*) filter (where v.voter_type = 'FACULTY')
    into v_voters, v_voted, v_students, v_faculty
  from public.voters v where v.event_id = v_event.id;

  select jsonb_build_object(
           'total', count(*),
           'active', count(*) filter (where c.status = 'ACTIVE'),
           'used', count(*) filter (where c.status = 'USED'),
           'revoked', count(*) filter (where c.status = 'REVOKED'),
           'active_assigned', count(*) filter (where c.status = 'ACTIVE' and c.assigned_voter_id is not null),
           'active_unassigned', count(*) filter (where c.status = 'ACTIVE' and c.assigned_voter_id is null),
           'never_exported', count(*) filter (where c.status = 'ACTIVE' and c.exported_at is null))
    into v_codes
  from public.voter_codes c where c.event_id = v_event.id;

  select ec.ballots_cast into v_ballots from public.event_counters ec where ec.event_id = v_event.id;

  if v_event.allowlist_required or v_voters > 0 then
    v_base := v_voters;
    v_base_source := 'registered_voters';
  elsif v_event.codes_required then
    v_base := least(((v_codes ->> 'active')::integer + (v_codes ->> 'used')::integer), v_event.max_ballots);
    v_base_source := 'issued_codes';
  else
    v_base := v_event.max_ballots;
    v_base_source := 'max_ballots';
  end if;

  return jsonb_build_object(
    'event', to_jsonb(v_event),
    'voters', jsonb_build_object('total', v_voters, 'voted', v_voted, 'pending', v_voters - v_voted,
                                 'students', v_students, 'faculty', v_faculty),
    'codes', v_codes,
    'ballots_cast', coalesce(v_ballots, 0),
    'votes_cast', (select count(*) from public.votes vt where vt.event_id = v_event.id),
    'participation', jsonb_build_object(
      'base', v_base,
      'base_source', v_base_source,
      'percent', case when v_base > 0 then round(100.0 * coalesce(v_ballots, 0) / v_base, 1) else 0 end),
    'admin', jsonb_build_object('email', v_admin.admin_email));
end;
$$;

drop function public.admin_update_event_settings(uuid, boolean, integer);

create or replace function public.admin_update_event_settings(
  p_event_id uuid,
  p_allowlist_required boolean,
  p_max_ballots integer,
  p_codes_required boolean default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_event public.events%rowtype;
begin
  select * into v_admin from private.require_admin();
  v_event := private.get_event_for_update(p_event_id);
  if v_event.status <> 'DRAFT' then
    perform private.raise_error('EVENT_SETTINGS_LOCKED', 'Settings can only change while the event is in DRAFT.');
  end if;
  if p_max_ballots is null or p_max_ballots < 1 or p_max_ballots > 100000 then
    perform private.raise_error('INVALID_INPUT', 'Maximum ballots must be between 1 and 100000.');
  end if;

  update public.events e
     set allowlist_required = coalesce(p_allowlist_required, e.allowlist_required),
         codes_required = coalesce(p_codes_required, e.codes_required),
         max_ballots = p_max_ballots
   where e.id = p_event_id;

  perform private.audit(p_event_id, v_admin.admin_user_id, v_admin.admin_email, 'event.settings_updated',
    'event', p_event_id::text,
    jsonb_build_object('allowlist_required', p_allowlist_required, 'codes_required', p_codes_required,
                       'max_ballots', p_max_ballots,
                       'previous', jsonb_build_object('allowlist_required', v_event.allowlist_required,
                                                      'codes_required', v_event.codes_required,
                                                      'max_ballots', v_event.max_ballots)));
  return jsonb_build_object('ok', true);
end;
$$;

grant execute on function public.admin_update_event_settings(uuid, boolean, integer, boolean) to authenticated;

-- -----------------------------------------------------------------------------
-- Privileges: re-apply deny-by-default after (re)creating functions, then grant.
-- -----------------------------------------------------------------------------
revoke all on all functions in schema public from public, anon, authenticated, service_role;
revoke all on all functions in schema private from public, anon, authenticated, service_role;

grant execute on function public.get_public_event(text) to anon, authenticated, service_role;
grant execute on function public.get_public_results(text) to anon, authenticated, service_role;

grant execute on function public.is_admin() to authenticated;
grant execute on function public.admin_get_dashboard(text) to authenticated;
grant execute on function public.admin_transition_event(uuid, text) to authenticated;
grant execute on function public.admin_update_event_settings(uuid, boolean, integer, boolean) to authenticated;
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

grant execute on function public.verify_voter(text, text, text, text, integer, text) to service_role;
grant execute on function public.cast_ballot(text, text, text, text, integer, text, uuid[], uuid) to service_role;
grant execute on function public.rate_limit_check(jsonb) to service_role;
grant execute on function public.service_grant_admin(text) to service_role;
grant execute on function public.service_revoke_admin(text) to service_role;
grant execute on function public.service_create_test_event(text, boolean, integer, boolean) to service_role;
grant execute on function public.service_transition_test_event(uuid, text) to service_role;
grant execute on function public.service_import_test_voters(uuid, jsonb) to service_role;
grant execute on function public.service_add_test_codes(uuid, jsonb) to service_role;
grant execute on function public.service_assign_test_codes(uuid) to service_role;
grant execute on function public.service_test_results(uuid) to service_role;
grant execute on function public.service_purge_test_event(uuid) to service_role;