-- =============================================================================
-- Administrative functions
--
-- public.admin_*   : callable by authenticated users; every one starts with
--                    private.require_admin() (admin allowlist) and writes an
--                    audit log entry for state changes.
-- public.service_* : callable only by service_role (automated/load tests); they
--                    refuse to operate on events that are not flagged is_test.
-- private.*        : shared implementations, not exposed through the Data API.
--
-- No function in this file returns individual ballots or links a voter to a
-- ballot. Results are only available as aggregates (private.compute_results).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Authorization and audit helpers
-- -----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.admin_users a
    where a.user_id = auth.uid() and a.is_active
  );
$$;

create or replace function private.require_admin(out admin_user_id uuid, out admin_email text)
language plpgsql
stable
set search_path = ''
as $$
begin
  select a.user_id, a.email into admin_user_id, admin_email
  from public.admin_users a
  where a.user_id = auth.uid() and a.is_active;

  if admin_user_id is null then
    raise exception using errcode = '42501', message = 'NOT_AUTHORIZED',
      detail = 'Administrator access required.';
  end if;
end;
$$;

create or replace function private.audit(
  p_event_id uuid,
  p_actor_id uuid,
  p_actor_email text,
  p_action text,
  p_target_type text,
  p_target_id text,
  p_details jsonb
)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.audit_logs (event_id, actor_user_id, actor_email, action, target_type, target_id, details)
  values (p_event_id, p_actor_id, coalesce(p_actor_email, case when p_actor_id is null then 'service_role' end),
          p_action, p_target_type, p_target_id, coalesce(p_details, '{}'::jsonb));
$$;

create or replace function private.raise_error(p_code text, p_detail text default null)
returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = p_code, detail = coalesce(p_detail, p_code);
end;
$$;

create or replace function private.get_event_for_update(p_event_id uuid)
returns public.events
language plpgsql
set search_path = ''
as $$
declare
  v_event public.events%rowtype;
begin
  select * into v_event from public.events e where e.id = p_event_id for update;
  if not found then
    perform private.raise_error('EVENT_NOT_FOUND', 'Event not found.');
  end if;
  return v_event;
end;
$$;

-- -----------------------------------------------------------------------------
-- Event creation and seeding
-- -----------------------------------------------------------------------------
create or replace function private.create_event(
  p_slug text,
  p_name text,
  p_college text,
  p_department text,
  p_is_test boolean,
  p_allowlist_required boolean,
  p_max_ballots integer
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
  insert into public.events (slug, name, college, department, is_test, allowlist_required, max_ballots)
  values (p_slug, p_name, coalesce(p_college, ''), coalesce(p_department, ''), p_is_test,
          coalesce(p_allowlist_required, true), coalesce(p_max_ballots, 180))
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

-- -----------------------------------------------------------------------------
-- Event state transitions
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

  -- Exclusive row lock: waits for every in-flight cast_ballot (FOR SHARE) to
  -- finish, and new ballots wait for this transaction, then see the new state.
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
    if not exists (select 1 from public.voter_codes c where c.event_id = p_event_id and c.status = 'ACTIVE') then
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
-- Voter allowlist import
-- p_rows: [{ "row": 2, "voter_type": "STUDENT", "full_name": "...",
--            "identity_number": "3GN23IC001", "semester": 3 }, ...]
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
    v_identity := private.normalize_identity(v_row ->> 'identity_number');
    v_name := private.normalize_person_name(v_row ->> 'full_name');
    v_semester_text := btrim(coalesce(v_row ->> 'semester', ''));
    v_semester := null;

    if v_type_text not in ('STUDENT', 'FACULTY') then
      v_error := 'INVALID_VOTER_TYPE';
    elsif char_length(v_name) < 2 or char_length(v_name) > 120 then
      v_error := 'INVALID_NAME';
    elsif v_type_text = 'STUDENT' and (v_identity !~ '^[A-Z0-9]{3,20}$' or v_identity !~ v_event.usn_pattern) then
      v_error := 'INVALID_USN';
    elsif v_type_text = 'FACULTY' and (v_identity !~ '^[A-Z0-9]{3,20}$' or v_identity !~ v_event.faculty_id_pattern) then
      v_error := 'INVALID_FACULTY_ID';
    elsif v_type_text = 'STUDENT' and v_semester_text !~ '^[1-8]$' then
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
    if v_type = 'STUDENT' then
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
-- Voting codes
-- p_codes: [{ "hash": "<64 hex>", "ciphertext": "<opaque>", "voter_id": null }]
-- -----------------------------------------------------------------------------
create or replace function private.insert_codes(
  p_event_id uuid,
  p_codes jsonb,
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
  v_item jsonb;
  v_serial integer;
  v_hash text;
  v_cipher text;
  v_voter_id uuid;
  v_new_id uuid;
  v_created jsonb := '[]'::jsonb;
  v_count integer := 0;
begin
  select * into v_event from public.events e where e.id = p_event_id for share;
  if not found then
    perform private.raise_error('EVENT_NOT_FOUND', 'Event not found.');
  end if;
  if v_event.status not in ('DRAFT', 'OPEN') then
    perform private.raise_error('EVENT_LOCKED', 'Codes cannot be generated after voting closes.');
  end if;
  if p_codes is null or jsonb_typeof(p_codes) <> 'array'
     or jsonb_array_length(p_codes) < 1 or jsonb_array_length(p_codes) > 1000 then
    perform private.raise_error('INVALID_INPUT', 'Provide between 1 and 1000 codes.');
  end if;

  -- Serialise serial allocation and assignment per event.
  perform pg_advisory_xact_lock(hashtextextended('codes:' || p_event_id::text, 0));
  select coalesce(max(c.serial), 0) into v_serial from public.voter_codes c where c.event_id = p_event_id;

  for v_item in select value from jsonb_array_elements(p_codes) loop
    v_hash := v_item ->> 'hash';
    v_cipher := v_item ->> 'ciphertext';
    v_voter_id := nullif(v_item ->> 'voter_id', '')::uuid;

    if v_hash is null or v_hash !~ '^[0-9a-f]{64}$' then
      perform private.raise_error('INVALID_INPUT', 'Invalid code hash.');
    end if;
    if v_cipher is not null and (char_length(v_cipher) > 512 or v_cipher !~ '^[A-Za-z0-9._~+/=-]+$') then
      perform private.raise_error('INVALID_INPUT', 'Invalid code ciphertext.');
    end if;
    if v_voter_id is not null and not exists (
      select 1 from public.voters v where v.id = v_voter_id and v.event_id = p_event_id and not v.has_voted) then
      perform private.raise_error('INVALID_VOTER', 'Voter not found, or already voted.');
    end if;

    v_serial := v_serial + 1;
    begin
      insert into public.voter_codes (event_id, serial, code_hash, code_ciphertext, assigned_voter_id)
      values (p_event_id, v_serial, v_hash, v_cipher, v_voter_id)
      returning id into v_new_id;
    exception when unique_violation then
      perform private.raise_error('CODE_COLLISION', 'Duplicate code or voter already has an active code.');
    end;

    v_count := v_count + 1;
    v_created := v_created || jsonb_build_array(jsonb_build_object('id', v_new_id, 'serial', v_serial));
  end loop;

  perform private.audit(p_event_id, p_actor_id, p_actor_email, 'codes.generated', 'event', p_event_id::text,
    jsonb_build_object('count', v_count));

  return jsonb_build_object('created', v_count, 'codes', v_created);
end;
$$;

create or replace function private.assign_codes_bulk(
  p_event_id uuid,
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
  v_assigned integer;
  v_waiting integer;
  v_free integer;
begin
  select * into v_event from public.events e where e.id = p_event_id for share;
  if not found then
    perform private.raise_error('EVENT_NOT_FOUND', 'Event not found.');
  end if;
  if v_event.status not in ('DRAFT', 'OPEN') then
    perform private.raise_error('EVENT_LOCKED', 'Codes cannot be assigned after voting closes.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('codes:' || p_event_id::text, 0));

  with pending as (
    select v.id as voter_id,
           row_number() over (order by v.voter_type, v.semester nulls last, v.full_name, v.identity_number) as rn
    from public.voters v
    where v.event_id = p_event_id
      and not v.has_voted
      and not exists (
        select 1 from public.voter_codes c
        where c.assigned_voter_id = v.id and c.status = 'ACTIVE')
  ),
  free as (
    select c.id as code_id, row_number() over (order by c.serial) as rn
    from public.voter_codes c
    where c.event_id = p_event_id and c.status = 'ACTIVE' and c.assigned_voter_id is null
  )
  update public.voter_codes c
     set assigned_voter_id = pending.voter_id
    from pending
    join free on free.rn = pending.rn
   where c.id = free.code_id;
  get diagnostics v_assigned = row_count;

  select count(*) into v_waiting from public.voters v
  where v.event_id = p_event_id and not v.has_voted
    and not exists (select 1 from public.voter_codes c where c.assigned_voter_id = v.id and c.status = 'ACTIVE');
  select count(*) into v_free from public.voter_codes c
  where c.event_id = p_event_id and c.status = 'ACTIVE' and c.assigned_voter_id is null;

  perform private.audit(p_event_id, p_actor_id, p_actor_email, 'codes.assigned_bulk', 'event', p_event_id::text,
    jsonb_build_object('assigned', v_assigned, 'voters_without_code', v_waiting, 'unassigned_codes', v_free));

  return jsonb_build_object('assigned', v_assigned, 'voters_without_code', v_waiting, 'unassigned_codes', v_free);
end;
$$;

create or replace function private.lock_active_code(p_code_id uuid)
returns public.voter_codes
language plpgsql
set search_path = ''
as $$
declare
  v_code public.voter_codes%rowtype;
  v_status public.event_status;
begin
  select * into v_code from public.voter_codes c where c.id = p_code_id;
  if not found then
    perform private.raise_error('CODE_NOT_FOUND', 'Voting code not found.');
  end if;
  select e.status into v_status from public.events e where e.id = v_code.event_id for share;
  if v_status not in ('DRAFT', 'OPEN') then
    perform private.raise_error('EVENT_LOCKED', 'Codes cannot change after voting closes.');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('codes:' || v_code.event_id::text, 0));
  select * into v_code from public.voter_codes c where c.id = p_code_id for update;
  if v_code.status <> 'ACTIVE' then
    perform private.raise_error('CODE_NOT_ACTIVE', 'Only unused, unrevoked codes can be changed.');
  end if;
  return v_code;
end;
$$;

create or replace function private.set_code_assignment(
  p_code_id uuid,
  p_voter_id uuid,
  p_actor_id uuid,
  p_actor_email text
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_code public.voter_codes%rowtype;
begin
  v_code := private.lock_active_code(p_code_id);

  if p_voter_id is not null then
    if not exists (
      select 1 from public.voters v
      where v.id = p_voter_id and v.event_id = v_code.event_id and not v.has_voted) then
      perform private.raise_error('INVALID_VOTER', 'Voter not found, or already voted.');
    end if;
    if exists (
      select 1 from public.voter_codes c
      where c.assigned_voter_id = p_voter_id and c.status = 'ACTIVE' and c.id <> p_code_id) then
      perform private.raise_error('VOTER_HAS_CODE', 'This voter already has an active code. Revoke it first.');
    end if;
  end if;

  update public.voter_codes c set assigned_voter_id = p_voter_id where c.id = p_code_id;

  perform private.audit(v_code.event_id, p_actor_id, p_actor_email,
    case when p_voter_id is null then 'codes.unassigned' else 'codes.assigned' end,
    'voter_code', p_code_id::text,
    jsonb_build_object('serial', v_code.serial, 'voter_id', p_voter_id));

  return jsonb_build_object('ok', true, 'code_id', p_code_id, 'voter_id', p_voter_id);
end;
$$;

create or replace function private.revoke_code(
  p_code_id uuid,
  p_reason text,
  p_actor_id uuid,
  p_actor_email text
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_code public.voter_codes%rowtype;
  v_reason text := left(private.normalize_person_name(p_reason), 200);
begin
  v_code := private.lock_active_code(p_code_id);

  update public.voter_codes c
     set status = 'REVOKED', revoked_at = now(), revoked_reason = nullif(v_reason, ''), code_ciphertext = null
   where c.id = p_code_id;

  perform private.audit(v_code.event_id, p_actor_id, p_actor_email, 'codes.revoked', 'voter_code', p_code_id::text,
    jsonb_build_object('serial', v_code.serial, 'reason', nullif(v_reason, '')));

  return jsonb_build_object('ok', true, 'code_id', p_code_id);
end;
$$;

create or replace function private.replace_code(
  p_code_id uuid,
  p_new_hash text,
  p_new_ciphertext text,
  p_reason text,
  p_actor_id uuid,
  p_actor_email text
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_code public.voter_codes%rowtype;
  v_serial integer;
  v_new_id uuid;
  v_reason text := left(private.normalize_person_name(coalesce(p_reason, 'Replaced')), 200);
begin
  if p_new_hash is null or p_new_hash !~ '^[0-9a-f]{64}$' then
    perform private.raise_error('INVALID_INPUT', 'Invalid code hash.');
  end if;
  if p_new_ciphertext is not null and (char_length(p_new_ciphertext) > 512 or p_new_ciphertext !~ '^[A-Za-z0-9._~+/=-]+$') then
    perform private.raise_error('INVALID_INPUT', 'Invalid code ciphertext.');
  end if;

  v_code := private.lock_active_code(p_code_id);

  update public.voter_codes c
     set status = 'REVOKED', revoked_at = now(), revoked_reason = nullif(v_reason, ''), code_ciphertext = null
   where c.id = p_code_id;

  select coalesce(max(c.serial), 0) + 1 into v_serial from public.voter_codes c where c.event_id = v_code.event_id;

  begin
    insert into public.voter_codes (event_id, serial, code_hash, code_ciphertext, assigned_voter_id)
    values (v_code.event_id, v_serial, p_new_hash, p_new_ciphertext, v_code.assigned_voter_id)
    returning id into v_new_id;
  exception when unique_violation then
    perform private.raise_error('CODE_COLLISION', 'Duplicate code hash.');
  end;

  update public.voter_codes c set replaced_by_code_id = v_new_id where c.id = p_code_id;

  perform private.audit(v_code.event_id, p_actor_id, p_actor_email, 'codes.replaced', 'voter_code', p_code_id::text,
    jsonb_build_object('old_serial', v_code.serial, 'new_serial', v_serial, 'new_code_id', v_new_id,
                       'reason', nullif(v_reason, '')));

  return jsonb_build_object('ok', true, 'old_code_id', p_code_id, 'id', v_new_id, 'serial', v_serial);
end;
$$;

-- Returns encrypted unused codes (the app server decrypts them) and records
-- the export in the audit log.
create or replace function private.export_codes(
  p_event_id uuid,
  p_code_ids uuid[],
  p_purpose text,
  p_actor_id uuid,
  p_actor_email text
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_status public.event_status;
  v_rows jsonb;
  v_count integer;
begin
  select e.status into v_status from public.events e where e.id = p_event_id;
  if v_status is null then
    perform private.raise_error('EVENT_NOT_FOUND', 'Event not found.');
  end if;
  if v_status not in ('DRAFT', 'OPEN') then
    perform private.raise_error('EVENT_LOCKED', 'Codes cannot be exported after voting closes.');
  end if;
  if p_purpose is null or p_purpose not in ('export', 'print') then
    perform private.raise_error('INVALID_INPUT', 'Unknown export purpose.');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id,
           'serial', c.serial,
           'ciphertext', c.code_ciphertext,
           'voter', case when v.id is null then null else jsonb_build_object(
             'full_name', v.full_name,
             'identity_number', v.identity_number,
             'voter_type', v.voter_type,
             'semester', v.semester) end)
         order by c.serial), '[]'::jsonb),
         count(*)
    into v_rows, v_count
  from public.voter_codes c
  left join public.voters v on v.id = c.assigned_voter_id
  where c.event_id = p_event_id
    and c.status = 'ACTIVE'
    and c.code_ciphertext is not null
    and (p_code_ids is null or c.id = any (p_code_ids));

  update public.voter_codes c
     set exported_at = now()
   where c.event_id = p_event_id
     and c.status = 'ACTIVE'
     and c.code_ciphertext is not null
     and (p_code_ids is null or c.id = any (p_code_ids));

  perform private.audit(p_event_id, p_actor_id, p_actor_email,
    case p_purpose when 'print' then 'codes.printed' else 'codes.exported' end,
    'event', p_event_id::text, jsonb_build_object('count', v_count));

  return v_rows;
end;
$$;

-- -----------------------------------------------------------------------------
-- Aggregate integrity report (no individual data).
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
    'consistent', s.ballots = s.counter and s.ballots = s.voters_voted and s.ballots = s.codes_used
                  and s.votes = s.ballots * s.categories and s.incomplete_ballots = 0)
  from s;
$$;

-- =============================================================================
-- Public admin API (authenticated + admin allowlist)
-- =============================================================================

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

  -- Participation denominator: registered voters when an allowlist is used,
  -- otherwise issued (non-revoked) codes, capped by max_ballots.
  if v_event.allowlist_required or v_voters > 0 then
    v_base := v_voters;
    v_base_source := 'registered_voters';
  else
    v_base := least(((v_codes ->> 'active')::integer + (v_codes ->> 'used')::integer), v_event.max_ballots);
    v_base_source := 'issued_codes';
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

create or replace function public.admin_transition_event(p_event_id uuid, p_to_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
begin
  select * into v_admin from private.require_admin();
  return private.transition_event(p_event_id, p_to_status, v_admin.admin_user_id, v_admin.admin_email);
end;
$$;

create or replace function public.admin_update_event_settings(
  p_event_id uuid,
  p_allowlist_required boolean,
  p_max_ballots integer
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
         max_ballots = p_max_ballots
   where e.id = p_event_id;

  perform private.audit(p_event_id, v_admin.admin_user_id, v_admin.admin_email, 'event.settings_updated',
    'event', p_event_id::text,
    jsonb_build_object('allowlist_required', p_allowlist_required, 'max_ballots', p_max_ballots,
                       'previous', jsonb_build_object('allowlist_required', v_event.allowlist_required,
                                                      'max_ballots', v_event.max_ballots)));
  return jsonb_build_object('ok', true);
end;
$$;

-- p_set_photo = false keeps the current photo; true sets it to p_photo_path
-- (NULL removes it). Returns the previous photo path so the caller can delete
-- the old storage object.
create or replace function public.admin_update_participant(
  p_participant_id uuid,
  p_display_name text,
  p_photo_path text,
  p_set_photo boolean
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_participant public.participants%rowtype;
  v_status public.event_status;
  v_name text := private.normalize_person_name(p_display_name);
begin
  select * into v_admin from private.require_admin();

  select * into v_participant from public.participants p where p.id = p_participant_id;
  if not found then
    perform private.raise_error('PARTICIPANT_NOT_FOUND', 'Participant not found.');
  end if;
  select e.status into v_status from public.events e where e.id = v_participant.event_id for update;
  if v_status <> 'DRAFT' then
    perform private.raise_error('CANDIDATES_LOCKED', 'Participants are locked once voting opens.');
  end if;
  if char_length(v_name) < 1 or char_length(v_name) > 100 then
    perform private.raise_error('INVALID_INPUT', 'Name must be 1 to 100 characters.');
  end if;
  if p_set_photo and p_photo_path is not null
     and (p_photo_path !~ '^[A-Za-z0-9][A-Za-z0-9/_.-]{0,299}$' or p_photo_path ~ '\.\.') then
    perform private.raise_error('INVALID_INPUT', 'Invalid photo path.');
  end if;

  update public.participants p
     set display_name = v_name,
         photo_path = case when p_set_photo then p_photo_path else p.photo_path end
   where p.id = p_participant_id;

  perform private.audit(v_participant.event_id, v_admin.admin_user_id, v_admin.admin_email, 'participant.updated',
    'participant', p_participant_id::text,
    jsonb_build_object('code', v_participant.code,
                       'previous_name', v_participant.display_name, 'new_name', v_name,
                       'photo_changed', coalesce(p_set_photo, false)));

  return jsonb_build_object('ok', true, 'previous_photo_path', v_participant.photo_path);
end;
$$;

create or replace function public.admin_import_voters(p_event_id uuid, p_rows jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
begin
  select * into v_admin from private.require_admin();
  return private.import_voters(p_event_id, p_rows, v_admin.admin_user_id, v_admin.admin_email);
end;
$$;

create or replace function public.admin_remove_voter(p_voter_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_voter public.voters%rowtype;
  v_status public.event_status;
begin
  select * into v_admin from private.require_admin();
  select * into v_voter from public.voters v where v.id = p_voter_id for update;
  if not found then
    perform private.raise_error('VOTER_NOT_FOUND', 'Voter not found.');
  end if;
  select e.status into v_status from public.events e where e.id = v_voter.event_id;
  if v_status not in ('DRAFT', 'OPEN') then
    perform private.raise_error('EVENT_LOCKED', 'Voters cannot be removed after voting closes.');
  end if;
  if v_voter.has_voted then
    perform private.raise_error('VOTER_LOCKED', 'This identity has already voted.');
  end if;

  delete from public.voters v where v.id = p_voter_id;

  perform private.audit(v_voter.event_id, v_admin.admin_user_id, v_admin.admin_email, 'voters.removed',
    'voter', p_voter_id::text,
    jsonb_build_object('voter_type', v_voter.voter_type, 'identity_suffix', right(v_voter.identity_number, 3)));
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.admin_list_voters(
  p_event_id uuid,
  p_status text default 'all',
  p_search text default null,
  p_limit integer default 100,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_pattern text;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_total integer;
  v_rows jsonb;
begin
  select * into v_admin from private.require_admin();
  if coalesce(p_status, 'all') not in ('all', 'voted', 'pending') then
    perform private.raise_error('INVALID_INPUT', 'Unknown status filter.');
  end if;

  v_pattern := nullif(btrim(coalesce(p_search, '')), '');
  if v_pattern is not null then
    v_pattern := '%' || replace(replace(replace(left(v_pattern, 60), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  with filtered as (
    select v.*
    from public.voters v
    where v.event_id = p_event_id
      and (coalesce(p_status, 'all') = 'all'
           or (p_status = 'voted' and v.has_voted)
           or (p_status = 'pending' and not v.has_voted))
      and (v_pattern is null or v.full_name ilike v_pattern or v.identity_number ilike v_pattern)
  )
  select (select count(*) from filtered),
         coalesce((
           select jsonb_agg(row_json)
           from (
             select jsonb_build_object(
                      'id', f.id,
                      'voter_type', f.voter_type,
                      'identity_number', f.identity_number,
                      'full_name', f.full_name,
                      'semester', f.semester,
                      'source', f.source,
                      'has_voted', f.has_voted,
                      'voted_at', f.voted_at,
                      'active_code_serial', (select c.serial from public.voter_codes c
                                             where c.assigned_voter_id = f.id and c.status = 'ACTIVE' limit 1)) as row_json
             from filtered f
             order by f.voter_type, f.semester nulls last, f.full_name, f.identity_number
             limit v_limit offset v_offset
           ) page), '[]'::jsonb)
    into v_total, v_rows;

  return jsonb_build_object('total', v_total, 'limit', v_limit, 'offset', v_offset, 'rows', v_rows);
end;
$$;

create or replace function public.admin_create_codes(p_event_id uuid, p_codes jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
begin
  select * into v_admin from private.require_admin();
  return private.insert_codes(p_event_id, p_codes, v_admin.admin_user_id, v_admin.admin_email);
end;
$$;

create or replace function public.admin_list_codes(
  p_event_id uuid,
  p_status text default 'all',
  p_limit integer default 200,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 1000);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_total integer;
  v_rows jsonb;
begin
  select * into v_admin from private.require_admin();
  if coalesce(p_status, 'all') not in ('all', 'ACTIVE', 'USED', 'REVOKED') then
    perform private.raise_error('INVALID_INPUT', 'Unknown status filter.');
  end if;

  select count(*) into v_total from public.voter_codes c
  where c.event_id = p_event_id and (coalesce(p_status, 'all') = 'all' or c.status::text = p_status);

  select coalesce(jsonb_agg(row_json), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
             'id', c.id,
             'serial', c.serial,
             'status', c.status,
             'assigned_voter_id', c.assigned_voter_id,
             'assigned_voter', case when v.id is null then null else jsonb_build_object(
               'full_name', v.full_name, 'identity_number', v.identity_number,
               'voter_type', v.voter_type, 'has_voted', v.has_voted) end,
             'used_at', c.used_at,
             'revoked_at', c.revoked_at,
             'revoked_reason', c.revoked_reason,
             'replaced_by_code_id', c.replaced_by_code_id,
             'exported_at', c.exported_at,
             'created_at', c.created_at) as row_json
    from public.voter_codes c
    left join public.voters v on v.id = c.assigned_voter_id
    where c.event_id = p_event_id and (coalesce(p_status, 'all') = 'all' or c.status::text = p_status)
    order by c.serial
    limit v_limit offset v_offset
  ) page;

  return jsonb_build_object('total', v_total, 'limit', v_limit, 'offset', v_offset, 'rows', v_rows);
end;
$$;

create or replace function public.admin_assign_codes(p_event_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
begin
  select * into v_admin from private.require_admin();
  return private.assign_codes_bulk(p_event_id, v_admin.admin_user_id, v_admin.admin_email);
end;
$$;

create or replace function public.admin_set_code_assignment(p_code_id uuid, p_voter_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
begin
  select * into v_admin from private.require_admin();
  return private.set_code_assignment(p_code_id, p_voter_id, v_admin.admin_user_id, v_admin.admin_email);
end;
$$;

create or replace function public.admin_revoke_code(p_code_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
begin
  select * into v_admin from private.require_admin();
  return private.revoke_code(p_code_id, p_reason, v_admin.admin_user_id, v_admin.admin_email);
end;
$$;

create or replace function public.admin_replace_code(
  p_code_id uuid,
  p_new_hash text,
  p_new_ciphertext text,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
begin
  select * into v_admin from private.require_admin();
  return private.replace_code(p_code_id, p_new_hash, p_new_ciphertext, p_reason,
                              v_admin.admin_user_id, v_admin.admin_email);
end;
$$;

create or replace function public.admin_export_codes(
  p_event_id uuid,
  p_code_ids uuid[] default null,
  p_purpose text default 'export'
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
begin
  select * into v_admin from private.require_admin();
  return private.export_codes(p_event_id, p_code_ids, p_purpose, v_admin.admin_user_id, v_admin.admin_email);
end;
$$;

create or replace function public.admin_get_results(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_event public.events%rowtype;
begin
  select * into v_admin from private.require_admin();
  select * into v_event from public.events e where e.id = p_event_id;
  if not found then
    perform private.raise_error('EVENT_NOT_FOUND', 'Event not found.');
  end if;
  return jsonb_build_object(
    'status', v_event.status,
    'revealed_at', v_event.revealed_at,
    'results', private.compute_results(p_event_id),
    'integrity', private.integrity_report(p_event_id));
end;
$$;

create or replace function public.admin_list_audit_logs(
  p_event_id uuid,
  p_limit integer default 100,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
begin
  select * into v_admin from private.require_admin();
  return jsonb_build_object(
    'total', (select count(*) from public.audit_logs a where a.event_id = p_event_id),
    'rows', coalesce((
      select jsonb_agg(row_json)
      from (
        select jsonb_build_object(
                 'id', a.id, 'action', a.action, 'actor_email', a.actor_email,
                 'target_type', a.target_type, 'target_id', a.target_id,
                 'details', a.details, 'created_at', a.created_at) as row_json
        from public.audit_logs a
        where a.event_id = p_event_id
        order by a.created_at desc, a.id desc
        limit v_limit offset v_offset
      ) page), '[]'::jsonb));
end;
$$;

-- Lets the app server record admin actions that happen outside the database
-- (results CSV download, photo upload). Restricted to a fixed action list.
create or replace function public.admin_record_action(
  p_event_id uuid,
  p_action text,
  p_target_type text default null,
  p_target_id text default null,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin record;
begin
  select * into v_admin from private.require_admin();
  if p_action is null or p_action not in (
       'results.exported', 'participant.photo_uploaded', 'participant.photo_removed', 'admin.login') then
    perform private.raise_error('INVALID_INPUT', 'Action not allowed.');
  end if;
  if p_details is not null and (jsonb_typeof(p_details) <> 'object' or pg_column_size(p_details) > 4000) then
    perform private.raise_error('INVALID_INPUT', 'Details must be a small JSON object.');
  end if;
  perform private.audit(p_event_id, v_admin.admin_user_id, v_admin.admin_email, p_action,
                        left(p_target_type, 40), left(p_target_id, 80), p_details);
end;
$$;

-- =============================================================================
-- Admin allowlist management (service_role only, used by scripts/create-admin.ts)
-- =============================================================================

create or replace function public.service_grant_admin(p_email text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_email text;
begin
  select u.id, u.email into v_user_id, v_email
  from auth.users u
  where lower(u.email) = lower(btrim(p_email));
  if v_user_id is null then
    perform private.raise_error('USER_NOT_FOUND', 'Create the Supabase Auth user first.');
  end if;

  insert into public.admin_users (user_id, email, is_active)
  values (v_user_id, lower(v_email), true)
  on conflict (user_id) do update set is_active = true, email = excluded.email;

  perform private.audit(null, null, null, 'admin.granted', 'admin_user', v_user_id::text,
                        jsonb_build_object('email', lower(v_email)));
  return jsonb_build_object('ok', true, 'user_id', v_user_id);
end;
$$;

create or replace function public.service_revoke_admin(p_email text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
begin
  update public.admin_users a set is_active = false
  where lower(a.email) = lower(btrim(p_email))
  returning a.user_id into v_user_id;
  if v_user_id is null then
    perform private.raise_error('USER_NOT_FOUND', 'No administrator with that email.');
  end if;
  perform private.audit(null, null, null, 'admin.revoked', 'admin_user', v_user_id::text,
                        jsonb_build_object('email', lower(btrim(p_email))));
  return jsonb_build_object('ok', true, 'user_id', v_user_id);
end;
$$;

-- =============================================================================
-- Service-role API for automated and load testing (test events only)
-- =============================================================================

create or replace function private.require_test_event(p_event_id uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not exists (select 1 from public.events e where e.id = p_event_id and e.is_test) then
    perform private.raise_error('NOT_A_TEST_EVENT', 'This operation is only allowed on test events.');
  end if;
end;
$$;

create or replace function public.service_create_test_event(
  p_slug text,
  p_allowlist_required boolean default true,
  p_max_ballots integer default 180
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
                               true, p_allowlist_required, p_max_ballots);
  perform private.audit(v_id, null, null, 'test.event_created', 'event', v_id::text, jsonb_build_object('slug', p_slug));
  return v_id;
end;
$$;

create or replace function public.service_transition_test_event(p_event_id uuid, p_to_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_test_event(p_event_id);
  return private.transition_event(p_event_id, p_to_status, null, null);
end;
$$;

create or replace function public.service_import_test_voters(p_event_id uuid, p_rows jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_test_event(p_event_id);
  return private.import_voters(p_event_id, p_rows, null, null);
end;
$$;

create or replace function public.service_add_test_codes(p_event_id uuid, p_codes jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_test_event(p_event_id);
  return private.insert_codes(p_event_id, p_codes, null, null);
end;
$$;

create or replace function public.service_assign_test_codes(p_event_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform private.require_test_event(p_event_id);
  return private.assign_codes_bulk(p_event_id, null, null);
end;
$$;

create or replace function public.service_test_results(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_test_event(p_event_id);
  return jsonb_build_object(
    'results', private.compute_results(p_event_id),
    'integrity', private.integrity_report(p_event_id));
end;
$$;

create or replace function public.service_purge_test_event(p_event_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_slug text;
begin
  perform private.require_test_event(p_event_id);
  select e.slug into v_slug from public.events e where e.id = p_event_id for update;

  perform set_config('app.purging_test_event', 'on', true);
  delete from public.votes v where v.event_id = p_event_id;
  delete from public.ballots b where b.event_id = p_event_id;
  delete from public.voter_codes c where c.event_id = p_event_id;
  delete from public.voters v where v.event_id = p_event_id;
  delete from public.participants p where p.event_id = p_event_id;
  delete from public.categories c where c.event_id = p_event_id;
  delete from public.event_counters ec where ec.event_id = p_event_id;
  delete from public.events e where e.id = p_event_id;
  perform set_config('app.purging_test_event', 'off', true);

  perform private.audit(p_event_id, null, null, 'test.event_purged', 'event', p_event_id::text,
                        jsonb_build_object('slug', v_slug));
  return jsonb_build_object('ok', true);
end;
$$;
