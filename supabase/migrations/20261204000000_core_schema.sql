-- =============================================================================
-- Freshers 2026 voting system: core schema
--
-- Design notes
-- * Voter identity (voters, voter_codes) and ballot selections (ballots, votes)
--   live in separate tables with NO foreign key between them. A ballot only
--   knows its event; it carries no timestamp, no voter reference and a random
--   UUID primary key, so admins cannot join a voter to a ballot.
-- * Voting codes are never stored in plain text. code_hash is an
--   HMAC-SHA-256 (hex) computed by the application server with a secret that
--   never reaches the database. code_ciphertext (AES-256-GCM, also produced by
--   the app server) lets admins re-print unused codes; it is wiped as soon as a
--   code is used or revoked.
-- * All writes go through SECURITY DEFINER functions (see later migrations).
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

-- Internal helpers live in a schema that is not exposed through the Data API.
create schema if not exists private;
revoke all on schema private from public;

-- -----------------------------------------------------------------------------
-- Enumerations
-- -----------------------------------------------------------------------------
create type public.event_status as enum ('DRAFT', 'OPEN', 'CLOSED', 'REVEALED');
create type public.voter_type as enum ('STUDENT', 'FACULTY');
create type public.voter_code_status as enum ('ACTIVE', 'USED', 'REVOKED');
create type public.voter_source as enum ('ALLOWLIST', 'SELF_REGISTERED');

-- -----------------------------------------------------------------------------
-- events
-- -----------------------------------------------------------------------------
create table public.events (
  id                 uuid primary key default gen_random_uuid(),
  slug               text not null,
  name               text not null,
  college            text not null default '',
  department         text not null default '',
  status             public.event_status not null default 'DRAFT',
  is_test            boolean not null default false,
  allowlist_required boolean not null default true,
  max_ballots        integer not null default 180,
  -- Patterns are applied to the normalised identity (upper-case, alphanumeric only).
  usn_pattern        text not null default '^[1-4][A-Z]{2}[0-9]{2}[A-Z]{2,3}[0-9]{3}$',
  faculty_id_pattern text not null default '^[A-Z0-9]{3,20}$',
  opened_at          timestamptz,
  closed_at          timestamptz,
  revealed_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint events_slug_unique unique (slug),
  constraint events_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{2,62}$'),
  constraint events_name_length check (char_length(name) between 3 and 200),
  constraint events_max_ballots_range check (max_ballots between 1 and 100000),
  constraint events_opened_at_matches_status check ((status = 'DRAFT') = (opened_at is null)),
  constraint events_closed_at_matches_status check ((status in ('CLOSED', 'REVEALED')) = (closed_at is not null)),
  constraint events_revealed_at_matches_status check ((status = 'REVEALED') = (revealed_at is not null))
);

-- Ballot counter kept in its own row so that the per-ballot increment does not
-- need an exclusive lock on the event row (voters hold FOR SHARE on it).
create table public.event_counters (
  event_id     uuid primary key references public.events (id) on delete cascade,
  ballots_cast integer not null default 0,
  constraint event_counters_non_negative check (ballots_cast >= 0)
);

-- -----------------------------------------------------------------------------
-- categories and participants
-- -----------------------------------------------------------------------------
create table public.categories (
  id            uuid primary key default gen_random_uuid(),
  event_id      uuid not null references public.events (id) on delete cascade,
  code          text not null,
  name          text not null,
  semester      smallint,
  display_order smallint not null,
  created_at    timestamptz not null default now(),
  constraint categories_code_format check (code ~ '^[A-Z0-9]{1,10}$'),
  constraint categories_name_length check (char_length(name) between 2 and 120),
  constraint categories_semester_range check (semester is null or semester between 1 and 8),
  constraint categories_event_code_unique unique (event_id, code),
  constraint categories_event_order_unique unique (event_id, display_order),
  constraint categories_id_event_unique unique (id, event_id)
);

create table public.participants (
  id            uuid primary key default gen_random_uuid(),
  event_id      uuid not null,
  category_id   uuid not null,
  code          text not null,
  display_name  text not null,
  photo_path    text,
  display_order smallint not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint participants_category_fk foreign key (category_id, event_id)
    references public.categories (id, event_id) on delete cascade,
  constraint participants_code_format check (code ~ '^[A-Z0-9]{1,12}$'),
  constraint participants_name_length check (char_length(btrim(display_name)) between 1 and 100),
  constraint participants_photo_path_format check (photo_path is null or photo_path ~ '^[A-Za-z0-9][A-Za-z0-9/_.-]{0,299}$'),
  constraint participants_event_code_unique unique (event_id, code),
  constraint participants_category_order_unique unique (category_id, display_order),
  constraint participants_id_category_unique unique (id, category_id)
);

create index participants_event_idx on public.participants (event_id);

-- -----------------------------------------------------------------------------
-- voters (identity side)
-- -----------------------------------------------------------------------------
create table public.voters (
  id                uuid primary key default gen_random_uuid(),
  event_id          uuid not null references public.events (id) on delete cascade,
  voter_type        public.voter_type not null,
  identity_number   text not null,
  full_name         text not null,
  semester          smallint,
  source            public.voter_source not null default 'ALLOWLIST',
  has_voted         boolean not null default false,
  voted_at          timestamptz,
  -- Client-generated idempotency key of the submission that consumed this
  -- identity; lets a retried request after a network failure receive the
  -- original confirmation instead of an error.
  submission_key    uuid,
  confirmation_code text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint voters_identity_unique unique (event_id, identity_number),
  constraint voters_id_event_unique unique (id, event_id),
  constraint voters_identity_format check (identity_number ~ '^[A-Z0-9]{3,20}$'),
  constraint voters_name_length check (char_length(full_name) between 2 and 120),
  constraint voters_semester_by_type check (
    (voter_type = 'STUDENT' and semester between 1 and 8)
    or (voter_type = 'FACULTY' and semester is null)
  ),
  constraint voters_voted_consistency check (
    (has_voted and voted_at is not null and confirmation_code is not null)
    or (not has_voted and voted_at is null and submission_key is null and confirmation_code is null)
  )
);

create index voters_event_status_idx on public.voters (event_id, has_voted);

-- -----------------------------------------------------------------------------
-- voter_codes (single-use voting codes)
-- -----------------------------------------------------------------------------
create table public.voter_codes (
  id                  uuid primary key default gen_random_uuid(),
  event_id            uuid not null references public.events (id) on delete cascade,
  serial              integer not null,
  code_hash           text not null,
  code_ciphertext     text,
  status              public.voter_code_status not null default 'ACTIVE',
  assigned_voter_id   uuid,
  used_by_voter_id    uuid,
  used_at             timestamptz,
  revoked_at          timestamptz,
  revoked_reason      text,
  replaced_by_code_id uuid references public.voter_codes (id),
  exported_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint voter_codes_hash_unique unique (code_hash),
  constraint voter_codes_serial_unique unique (event_id, serial),
  constraint voter_codes_hash_format check (code_hash ~ '^[0-9a-f]{64}$'),
  constraint voter_codes_serial_positive check (serial > 0),
  constraint voter_codes_assigned_voter_fk foreign key (assigned_voter_id, event_id)
    references public.voters (id, event_id) on delete set null (assigned_voter_id),
  constraint voter_codes_used_by_voter_fk foreign key (used_by_voter_id, event_id)
    references public.voters (id, event_id),
  constraint voter_codes_status_consistency check (
    (status = 'ACTIVE' and used_by_voter_id is null and used_at is null and revoked_at is null)
    or (status = 'USED' and used_by_voter_id is not null and used_at is not null and revoked_at is null and code_ciphertext is null)
    or (status = 'REVOKED' and revoked_at is not null and used_by_voter_id is null and code_ciphertext is null)
  ),
  constraint voter_codes_reason_length check (revoked_reason is null or char_length(revoked_reason) <= 200)
);

-- One active (unused) code per assigned identity, and one consumed code per identity.
create unique index voter_codes_one_active_per_voter
  on public.voter_codes (assigned_voter_id)
  where status = 'ACTIVE' and assigned_voter_id is not null;
create unique index voter_codes_one_use_per_voter
  on public.voter_codes (used_by_voter_id)
  where used_by_voter_id is not null;
create index voter_codes_event_status_idx on public.voter_codes (event_id, status);

-- -----------------------------------------------------------------------------
-- ballots and votes (selection side, anonymous)
-- -----------------------------------------------------------------------------
create table public.ballots (
  id       uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id),
  constraint ballots_id_event_unique unique (id, event_id)
);

create index ballots_event_idx on public.ballots (event_id);

create table public.votes (
  id             uuid primary key default gen_random_uuid(),
  ballot_id      uuid not null,
  event_id       uuid not null,
  category_id    uuid not null,
  participant_id uuid not null,
  constraint votes_ballot_fk foreign key (ballot_id, event_id)
    references public.ballots (id, event_id) on delete cascade,
  constraint votes_category_fk foreign key (category_id, event_id)
    references public.categories (id, event_id),
  constraint votes_participant_fk foreign key (participant_id, category_id)
    references public.participants (id, category_id),
  -- Exactly one selection per category per ballot.
  constraint votes_ballot_category_unique unique (ballot_id, category_id)
);

create index votes_tally_idx on public.votes (event_id, category_id, participant_id);
create index votes_participant_idx on public.votes (participant_id);

-- -----------------------------------------------------------------------------
-- admin_users (allowlist of Supabase Auth users allowed into /admin)
-- -----------------------------------------------------------------------------
create table public.admin_users (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  email      text not null,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  constraint admin_users_email_unique unique (email)
);

-- -----------------------------------------------------------------------------
-- audit_logs (append-only; event_id intentionally has no FK so logs survive
-- purging of test events)
-- -----------------------------------------------------------------------------
create table public.audit_logs (
  id            bigint generated always as identity primary key,
  event_id      uuid,
  actor_user_id uuid,
  actor_email   text,
  action        text not null,
  target_type   text,
  target_id     text,
  details       jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  constraint audit_logs_action_format check (action ~ '^[a-z][a-z0-9_.]{1,63}$')
);

create index audit_logs_event_created_idx on public.audit_logs (event_id, created_at desc);

-- -----------------------------------------------------------------------------
-- rate_limits (fixed-window counters; keys are HMACs, never raw IPs/identities)
-- -----------------------------------------------------------------------------
create table public.rate_limits (
  bucket       text not null,
  key_hash     text not null,
  window_start timestamptz not null,
  hits         integer not null default 0,
  primary key (bucket, key_hash, window_start),
  constraint rate_limits_bucket_format check (bucket ~ '^[a-z][a-z0-9_]{1,39}$'),
  constraint rate_limits_key_format check (key_hash ~ '^[0-9a-f]{64}$')
);

create index rate_limits_window_idx on public.rate_limits (window_start);
