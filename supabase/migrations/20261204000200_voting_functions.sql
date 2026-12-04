-- =============================================================================
-- Voting functions
--
-- cast_ballot() is the only way a ballot can be recorded. It runs in a single
-- transaction (PostgREST wraps every RPC call in one) and takes locks in a
-- fixed order to stay deadlock-free:
--
--   1. events row                FOR SHARE   (state check; blocks CLOSE until we commit)
--   2. identity advisory lock    per (event, identity)  (covers identities not yet in voters)
--   3. voters row                FOR UPDATE
--   4. voter_codes row           FOR UPDATE
--   5. event_counters row        UPDATE      (ballot cap; serialises only the final step)
--
-- Admin state transitions take the events row FOR UPDATE, which waits for all
-- in-flight ballots holding FOR SHARE and makes new ballots wait until the
-- transition commits, after which they observe the new state.
-- =============================================================================

create or replace function private.normalize_identity(p_value text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select upper(regexp_replace(coalesce(p_value, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

create or replace function private.normalize_person_name(p_value text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  -- Drop non-whitespace control characters, then collapse whitespace (tabs, newlines) to single spaces.
  select btrim(regexp_replace(regexp_replace(coalesce(p_value, ''), '[\x01-\x08\x0E-\x1F\x7F]', '', 'g'), '\s+', ' ', 'g'));
$$;

create or replace function private.vote_error(p_code text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('ok', false, 'error', p_code);
$$;

create or replace function private.new_confirmation_code()
returns text
language sql
volatile
set search_path = ''
as $$
  select 'FR26-' || upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 4))
      || '-' || upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 4))
      || '-' || upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 4));
$$;

-- Returns the original confirmation when the same identity retries the same
-- submission (same idempotency key, same consumed code); otherwise NULL.
create or replace function private.find_replay(
  p_event_id uuid,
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
  join public.voter_codes c on c.used_by_voter_id = v.id
  where p_idempotency_key is not null
    and v.event_id = p_event_id
    and v.identity_number = private.normalize_identity(p_identity)
    and v.has_voted
    and v.submission_key = p_idempotency_key
    and c.code_hash = p_code_hash
  limit 1;
$$;

-- Shared identity + code evaluation used by verify_voter (no locks) and
-- cast_ballot (with locks). Never writes.
--
-- Check order is chosen so that callers without a valid code learn nothing
-- about identities: the code's existence is checked before the
-- already-voted and allowlist checks.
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
  -- Normalise and validate identity input.
  if p_voter_type is null or p_voter_type not in ('STUDENT', 'FACULTY') then
    out_error := 'INVALID_VOTER_TYPE';
    return;
  end if;
  out_voter_type := p_voter_type::public.voter_type;
  out_identity := private.normalize_identity(p_identity);
  out_full_name := private.normalize_person_name(p_full_name);

  if char_length(out_full_name) < 2 or char_length(out_full_name) > 120 then
    out_error := 'INVALID_NAME';
    return;
  end if;

  if out_voter_type = 'STUDENT' then
    if out_identity !~ '^[A-Z0-9]{3,20}$' or out_identity !~ p_event.usn_pattern then
      out_error := 'INVALID_USN';
      return;
    end if;
    if p_semester is null or p_semester < 1 or p_semester > 8 then
      out_error := 'INVALID_SEMESTER';
      return;
    end if;
    out_semester := p_semester::smallint;
  else
    if out_identity !~ '^[A-Z0-9]{3,20}$' or out_identity !~ p_event.faculty_id_pattern then
      out_error := 'INVALID_FACULTY_ID';
      return;
    end if;
    out_semester := null;
  end if;

  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    out_error := 'INVALID_CODE';
    return;
  end if;

  -- Lock identity, then code (fixed order).
  if p_lock then
    perform pg_advisory_xact_lock(hashtextextended('voter:' || p_event.id::text || ':' || out_identity, 0));
    select * into v_voter from public.voters v
      where v.event_id = p_event.id and v.identity_number = out_identity
      for update;
    select * into v_code from public.voter_codes c
      where c.code_hash = p_code_hash
      for update;
  else
    select * into v_voter from public.voters v
      where v.event_id = p_event.id and v.identity_number = out_identity;
    select * into v_code from public.voter_codes c
      where c.code_hash = p_code_hash;
  end if;

  -- Unknown, foreign or revoked codes are indistinguishable to the caller.
  if v_code.id is null or v_code.event_id <> p_event.id or v_code.status = 'REVOKED' then
    out_error := 'INVALID_CODE';
    return;
  end if;

  -- Already voted? A retry of the very same submission gets its confirmation back.
  if v_voter.id is not null and v_voter.has_voted then
    if p_idempotency_key is not null
       and v_voter.submission_key = p_idempotency_key
       and v_code.used_by_voter_id = v_voter.id then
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

  -- Allowlist / registered-identity checks.
  if v_voter.id is null then
    if p_event.allowlist_required then
      out_error := 'NOT_ELIGIBLE';
      return;
    end if;
  else
    if v_voter.voter_type <> out_voter_type
       or (out_voter_type = 'STUDENT' and v_voter.semester is distinct from out_semester) then
      out_error := 'IDENTITY_MISMATCH';
      return;
    end if;
  end if;

  -- Code must be unused and, if assigned, assigned to this identity.
  if v_code.status = 'USED' then
    out_error := 'CODE_ALREADY_USED';
    return;
  end if;
  if v_code.assigned_voter_id is not null
     and (v_voter.id is null or v_code.assigned_voter_id <> v_voter.id) then
    out_error := 'CODE_NOT_FOR_IDENTITY';
    return;
  end if;

  out_voter_id := v_voter.id;
  out_code_id := v_code.id;
end;
$$;

-- -----------------------------------------------------------------------------
-- verify_voter: read-only pre-check so the UI can show the ballot. Does not
-- reserve anything; cast_ballot re-validates everything under locks.
-- -----------------------------------------------------------------------------
create or replace function public.verify_voter(
  p_event_slug text,
  p_voter_type text,
  p_full_name text,
  p_identity text,
  p_semester integer,
  p_code_hash text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_event public.events%rowtype;
  v_eval record;
begin
  select * into v_event from public.events e where e.slug = p_event_slug;
  if not found then
    return private.vote_error('EVENT_NOT_FOUND');
  end if;
  if v_event.status <> 'OPEN' then
    return private.vote_error('EVENT_NOT_OPEN');
  end if;

  select * into v_eval from private.evaluate_voter(
    v_event, p_voter_type, p_full_name, p_identity, p_semester, p_code_hash, null, false);

  if v_eval.out_error is not null then
    return private.vote_error(v_eval.out_error);
  end if;
  if v_eval.out_replay is not null then
    return private.vote_error('ALREADY_VOTED');
  end if;

  return jsonb_build_object('ok', true, 'status', 'VERIFIED');
end;
$$;

-- -----------------------------------------------------------------------------
-- cast_ballot: the atomic voting transaction.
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
  -- 1. Lock and validate the event state.
  select * into v_event from public.events e where e.slug = p_event_slug for share;
  if not found then
    return private.vote_error('EVENT_NOT_FOUND');
  end if;
  if v_event.status <> 'OPEN' then
    -- A retry of a ballot that committed just before closing still gets its confirmation.
    v_replay := private.find_replay(v_event.id, p_identity, p_code_hash, p_idempotency_key);
    if v_replay is not null then
      return v_replay;
    end if;
    return private.vote_error('EVENT_NOT_OPEN');
  end if;

  -- 2-5. Normalise/validate identity, lock identity + code, check prior vote,
  --      eligibility and code validity.
  select * into v_eval from private.evaluate_voter(
    v_event, p_voter_type, p_full_name, p_identity, p_semester, p_code_hash, p_idempotency_key, true);

  if v_eval.out_replay is not null then
    return v_eval.out_replay;
  end if;
  if v_eval.out_error is not null then
    return private.vote_error(v_eval.out_error);
  end if;

  -- 6. Exactly one valid candidate for every category of this event.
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

  -- Ballot cap (e.g. 180 ballots => 720 votes). Row lock held until commit.
  update public.event_counters ec
     set ballots_cast = ec.ballots_cast + 1
   where ec.event_id = v_event.id
     and ec.ballots_cast < v_event.max_ballots;
  if not found then
    return private.vote_error('BALLOT_LIMIT_REACHED');
  end if;

  -- 7. Anonymous ballot: no voter reference, no timestamp.
  insert into public.ballots (event_id) values (v_event.id) returning id into v_ballot_id;

  -- 8. One vote per category. Weight is implicit (one row = one vote).
  insert into public.votes (ballot_id, event_id, category_id, participant_id)
  select v_ballot_id, v_event.id, p.category_id, p.id
  from public.participants p
  where p.event_id = v_event.id and p.id = any (p_participant_ids);
  get diagnostics v_vote_rows = row_count;
  if v_vote_rows <> v_category_count then
    raise exception using errcode = 'P0001', message = 'BALLOT_INCOMPLETE';
  end if;

  -- 9. Mark the identity as having voted (creating it when no allowlist is used).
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

  -- 10. Consume the code (and wipe its recoverable ciphertext).
  update public.voter_codes c
     set status = 'USED',
         used_by_voter_id = v_voter_id,
         used_at = v_now,
         code_ciphertext = null
   where c.id = v_eval.out_code_id and c.status = 'ACTIVE';
  if not found then
    raise exception using errcode = 'P0001', message = 'CONCURRENT_CODE_CONFLICT';
  end if;

  -- 11. Safe confirmation: nothing about the selections or the ballot id.
  return jsonb_build_object(
    'ok', true,
    'status', 'RECORDED',
    'confirmation', v_confirmation,
    'submitted_at', v_now);
end;
$$;

-- -----------------------------------------------------------------------------
-- Database-backed fixed-window rate limiting. p_cost = 0 peeks without
-- incrementing (used for "failed attempts" buckets).
-- -----------------------------------------------------------------------------
create or replace function private.rate_limit_apply(
  p_bucket text,
  p_key_hash text,
  p_limit integer,
  p_window_seconds integer,
  p_cost integer
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_window_start timestamptz;
  v_hits integer;
  v_allowed boolean;
begin
  if p_bucket is null or p_bucket !~ '^[a-z][a-z0-9_]{1,39}$'
     or p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$'
     or p_limit is null or p_limit < 1
     or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 86400
     or p_cost is null or p_cost < 0 or p_cost > 100 then
    raise exception using errcode = '22023', message = 'INVALID_RATE_LIMIT_ARGUMENT';
  end if;

  v_window_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  if p_cost = 0 then
    select rl.hits into v_hits from public.rate_limits rl
     where rl.bucket = p_bucket and rl.key_hash = p_key_hash and rl.window_start = v_window_start;
    v_hits := coalesce(v_hits, 0);
    v_allowed := v_hits < p_limit;
  else
    insert into public.rate_limits as rl (bucket, key_hash, window_start, hits)
    values (p_bucket, p_key_hash, v_window_start, p_cost)
    on conflict (bucket, key_hash, window_start)
      do update set hits = rl.hits + excluded.hits
    returning rl.hits into v_hits;
    v_allowed := v_hits <= p_limit;
  end if;

  return jsonb_build_object(
    'bucket', p_bucket,
    'allowed', v_allowed,
    'hits', v_hits,
    'limit', p_limit,
    'retry_after', greatest(1, ceil(extract(epoch from (v_window_start + make_interval(secs => p_window_seconds) - now())))::integer));
end;
$$;

-- Applies several limits in one round trip.
-- p_checks: [{ "bucket": "vote_ip", "key": "<64 hex HMAC>", "limit": 600,
--              "window": 600, "cost": 1 }, ...]
-- Returns { allowed, retry_after, checks: [...] }.
create or replace function public.rate_limit_check(p_checks jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_check jsonb;
  v_result jsonb;
  v_results jsonb := '[]'::jsonb;
  v_allowed boolean := true;
  v_retry integer := 0;
begin
  if p_checks is null or jsonb_typeof(p_checks) <> 'array'
     or jsonb_array_length(p_checks) < 1 or jsonb_array_length(p_checks) > 10 then
    raise exception using errcode = '22023', message = 'INVALID_RATE_LIMIT_ARGUMENT';
  end if;

  -- Fixed order (by bucket, key) avoids lock-order deadlocks between requests.
  for v_check in
    select value from jsonb_array_elements(p_checks)
    order by value ->> 'bucket', value ->> 'key'
  loop
    v_result := private.rate_limit_apply(
      v_check ->> 'bucket',
      v_check ->> 'key',
      (v_check ->> 'limit')::integer,
      (v_check ->> 'window')::integer,
      coalesce((v_check ->> 'cost')::integer, 1));
    v_results := v_results || jsonb_build_array(v_result);
    if not (v_result ->> 'allowed')::boolean then
      v_allowed := false;
      v_retry := greatest(v_retry, (v_result ->> 'retry_after')::integer);
    end if;
  end loop;

  -- Opportunistic cleanup of expired windows.
  if random() < 0.01 then
    delete from public.rate_limits rl where rl.window_start < now() - interval '1 day';
  end if;

  return jsonb_build_object('allowed', v_allowed, 'retry_after', v_retry, 'checks', v_results);
end;
$$;

-- -----------------------------------------------------------------------------
-- Results computation (single source of truth for winners and ties).
-- outcome: NO_VOTES (zero-vote category), WINNER (one leader), TIE (2+ leaders)
-- -----------------------------------------------------------------------------
create or replace function private.compute_results(p_event_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with tallies as (
    select p.category_id, p.id, p.code, p.display_name, p.photo_path, p.display_order,
           (select count(*) from public.votes v where v.participant_id = p.id and v.event_id = p_event_id)::integer as votes
    from public.participants p
    where p.event_id = p_event_id
  ),
  ranked as (
    select t.*,
           rank() over (partition by t.category_id order by t.votes desc) as vote_rank,
           max(t.votes) over (partition by t.category_id) as top_votes,
           sum(t.votes) over (partition by t.category_id) as category_total
    from tallies t
  ),
  flagged as (
    select r.*,
           (r.top_votes > 0 and r.votes = r.top_votes) as is_leader,
           count(*) filter (where r.top_votes > 0 and r.votes = r.top_votes)
             over (partition by r.category_id) as leader_count
    from ranked r
  )
  select jsonb_build_object(
    'ballots_cast', (select count(*) from public.ballots b where b.event_id = p_event_id),
    'votes_cast', (select count(*) from public.votes v where v.event_id = p_event_id),
    'categories', coalesce((
      select jsonb_agg(cat_json order by cat_order)
      from (
        select c.display_order as cat_order,
               jsonb_build_object(
                 'id', c.id,
                 'code', c.code,
                 'name', c.name,
                 'semester', c.semester,
                 'total_votes', coalesce((select max(f.category_total) from flagged f where f.category_id = c.id), 0),
                 'outcome', case
                   when coalesce((select max(f.top_votes) from flagged f where f.category_id = c.id), 0) = 0 then 'NO_VOTES'
                   when (select max(f.leader_count) from flagged f where f.category_id = c.id) = 1 then 'WINNER'
                   else 'TIE' end,
                 'leader_ids', coalesce((
                   select jsonb_agg(f.id order by f.display_order)
                   from flagged f where f.category_id = c.id and f.is_leader), '[]'::jsonb),
                 'participants', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'id', f.id,
                            'code', f.code,
                            'display_name', f.display_name,
                            'photo_path', f.photo_path,
                            'votes', f.votes,
                            'rank', f.vote_rank,
                            'is_leader', f.is_leader,
                            'is_winner', f.is_leader and f.leader_count = 1)
                          order by f.votes desc, f.display_order)
                   from flagged f where f.category_id = c.id), '[]'::jsonb)
               ) as cat_json
        from public.categories c
        where c.event_id = p_event_id
      ) cats
    ), '[]'::jsonb)
  );
$$;

-- -----------------------------------------------------------------------------
-- Public reads (no voter data, no tallies before REVEALED).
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

create or replace function public.get_public_results(p_event_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_event public.events%rowtype;
begin
  select * into v_event from public.events e where e.slug = p_event_slug;
  if not found then
    return null;
  end if;
  if v_event.status <> 'REVEALED' then
    return jsonb_build_object('published', false, 'status', v_event.status);
  end if;
  return jsonb_build_object(
    'published', true,
    'status', v_event.status,
    'revealed_at', v_event.revealed_at,
    'results', private.compute_results(v_event.id));
end;
$$;
