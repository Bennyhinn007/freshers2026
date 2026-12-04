# FORTIS 2026 – The Grand Freshers voting system

Backend-first voting application for **Freshers 2026**, Department of CSE (IoT & Cybersecurity including Blockchain Technology), Guru Nanak Dev Engineering College, Bidar. Built for about 180 students and faculty members voting in four categories.

- Next.js 16 (App Router, Cache Components), TypeScript, Tailwind CSS 4, basic shadcn/ui
- Supabase PostgreSQL (all voting logic in SQL functions), Supabase Auth (admins), Supabase Storage (photos)
- Zod validation, Vitest tests, deployable on Vercel

The UI is intentionally plain. All business rules live in the database and in `src/lib`, so the presentation layer can be replaced without touching them (see [Replacing the UI](#replacing-the-ui)).

---

## FORTIS 2026 public frontend and code-less voting

The public site (`/`, `/vote`, `/success`, `/results`) uses an editorial warm-neutral theme (`src/app/(public)/fortis.css`): Warm Ivory #F5F2EB, Muted Sand #E5DED2, Muted Imperial Gold #B79858 (accents only), Espresso #382E25 (type and CTAs), Stone Grey #817970, Soft Porcelain #FCFBF8 (cards). Cinzel is used only for the FORTIS 2026 wordmark (`.fortis-brand`); everything else is Plus Jakarta Sans. Both fonts are self-hosted at build time via `next/font`. The admin area keeps its plain styling.

**Voter identification (migration `20261204000700_codeless_voting.sql`)**
- Voters enter only **Full Name** and **USN**. No codes, OTPs, passwords or logins.
- Faculty type a single `.` in the USN field (the page does not display this instruction). The server treats a `.` USN as faculty and identifies them by their normalised full name (`Dr. Meera Rao` = `dr meera rao`), so a faculty name can vote once, exactly like a USN.
- `events.codes_required` (default `false` for the live event) switches voting codes back on; it is an admin setting on the dashboard and locks when voting opens. When it is on, the ballot shows a voting-code field.
- Semester is optional. All other guarantees are unchanged: one ballot per identity (unique constraint + identity lock), exactly one vote per category, equal weight, atomic transaction, voting only while OPEN.
- **Eligible-voter CSV:** put `.` in the `usn` column for faculty. With allowlist verification on, students must match a USN and faculty must match a registered name. Turn the allowlist off on the dashboard to let anyone with a valid USN vote.
- **Trade-off:** without codes, anyone who knows a classmate's USN (or a faculty member's name) could vote in their place. The allowlist limits votes to registered identities; it does not prove who is typing. Turn codes on if that matters.
- **Faculty sharing a name:** two faculty with identical names collide. The second sees "A ballot has already been recorded for this name". Register them with distinguishing initials in the CSV.

**Ballot UX:** a 2-second FORTIS intro (once per browser session; skipped with reduced motion). Candidate cards per category work as keyboard-accessible radio groups. A sticky 0/4 progress bar sits beside **Submit Vote**. Eligibility and duplicates are checked before a confirmation dialog appears, and a celebratory success screen shows the confirmation reference. Duplicate USNs, duplicate faculty names, closed voting, rate limits and network failures each get specific messages; submissions retry safely with an idempotency key.

No separate FORTIS loading animation was found in the repository, so `src/components/fortis/loader.tsx` implements a 2-second CSS intro. Replace it with the official animation if one exists.
## Contents

1. [Features](#features)
2. [How it works](#how-it-works)
3. [Security model](#security-model)
4. [Project structure](#project-structure)
5. [Supabase configuration](#supabase-configuration)
6. [Local development](#local-development)
7. [Vercel deployment](#vercel-deployment)
8. [Event-day runbook](#event-day-runbook)
9. [Testing](#testing)
10. [Voting API](#voting-api)
11. [Replacing the UI](#replacing-the-ui)
12. [Known limitations](#known-limitations)

---

## Features

**Voters** (`/vote`)
- Students enter full name, USN, semester and their single-use voting code. Faculty enter full name, faculty ID and code. The form switches fields by voter type.
- Identity numbers are normalised (`3gn-23 ic 001` becomes `3GN23IC001`) and validated on the server against the event's patterns.
- One ballot per identity with exactly one choice in each of the four categories, a review step, then an irreversible submission and a confirmation reference (`/success`).
- Safe retries: the browser retries failed submissions with the same idempotency key; a ballot that was already recorded returns its original confirmation.

**Public pages**
- `/` event information and candidates, `/results` official results (only after publication), `/projector` large status display with the voting QR code while open and winners after publication.

**Administrators** (`/admin`, Supabase Auth + allowlist)
- Dashboard: state transitions (DRAFT → OPEN → CLOSED → REVEALED), live ballot count, participation percentage, voted/pending counts, code statistics, settings, recent audit entries.
- `/admin/voters`: eligible-voter CSV import with row-level error report, voter list with voted/pending filter and search, removal of voters who have not voted.
- `/admin/participants`: rename the 12 seeded participants and upload optional photos while the event is in DRAFT.
- `/admin/codes`: generate 180 codes by default, assign codes to voters (bulk or by USN), revoke, revoke-and-replace, CSV export, printable slips (`/admin/codes/print`), common voting QR code (PNG/SVG).
- `/admin/results`: live aggregated counts, winner calculation, tie detection, zero-vote handling, integrity check, CSV export, publish button.
- `/admin/audit`: append-only audit log of administrative actions.

**Seeded data**: event `freshers-2026` with categories 5M, 5F, 3M, 3F and participants 5M1-5M3, 5F1-5F3, 3M1-3M3, 3F1-3F3.

## How it works

```
Browser ──HTTPS──> Next.js on Vercel ──service_role──> Supabase PostgREST ──> SQL functions
  (no Supabase       route handlers / Server Actions       (RPC only)            (all rules, locks,
   client code)      Zod validation, HMAC, rate limits                            audit, RLS)
```

### Atomic voting: `public.cast_ballot`

One PostgreSQL transaction (PostgREST wraps every RPC call in one) performs, in order:

1. Locks the event row `FOR SHARE` and requires status `OPEN`.
2. Normalises and validates name, voter type, USN/faculty ID and semester.
3. Takes a per-identity advisory lock (covers identities not yet in `voters`), then locks the voter row and the code row `FOR UPDATE`.
4. Rejects unknown, revoked or foreign codes, then checks whether the identity has already voted (a retry with the same idempotency key gets the original confirmation).
5. Checks the allowlist, the registered voter type and semester, that the code is unused and, if assigned, assigned to this identity.
6. Requires exactly one valid candidate for every category of the event.
7. Increments the ballot counter only while it is below `max_ballots` (180).
8. Inserts an anonymous ballot and its four votes.
9. Marks the identity as voted (or creates it when the allowlist is disabled).
10. Consumes the code and wipes its recoverable ciphertext.
11. Returns `{ ok, status, confirmation, submitted_at }` and nothing about the selections.

The code's existence is checked before the already-voted and allowlist checks, so a caller without a valid code learns nothing about which identities are registered or have voted.

Locks are always taken in the same order (event, identity, code, counter), so concurrent ballots cannot deadlock. Two submissions for the same identity serialise on the identity lock; two identities using one code serialise on the code row.

### Closing synchronises with in-flight ballots

Every ballot holds `FOR SHARE` on the event row until it commits. Closing (`admin_transition_event`) takes `FOR UPDATE` on the same row, so it waits for every in-flight ballot to finish, and ballots that start meanwhile wait for the close and then see `CLOSED`. The close audit entry records the final ballot count it waited for.

### Database-level guarantees (triggers and constraints)

- Unique identity per event (`voters(event_id, identity_number)`), globally unique code hashes, one active code per voter, one consumed code per voter, one vote per category per ballot (`votes(ballot_id, category_id)`).
- A deferred constraint trigger rejects at COMMIT any ballot that does not have exactly one vote in every category, so partial ballots can never be committed.
- Ballots and votes are immutable (no UPDATE/DELETE, even for the table owner, except purging test events). Ballots can only be inserted while the event is OPEN.
- Voted identities and used or revoked codes are frozen.
- Event state can only move DRAFT → OPEN → CLOSED → REVEALED; settings, categories and participants are locked once the event leaves DRAFT.
- The audit log is append-only (UPDATE, DELETE and TRUNCATE are blocked).

## Security model

| Concern | Implementation |
| --- | --- |
| RLS | Enabled on every table with no row policies for `anon`/`authenticated`. Table privileges are revoked from `anon`, `authenticated` and `service_role` (RLS does not cover TRUNCATE). All access goes through `SECURITY DEFINER` functions with `search_path = ''` and explicit `EXECUTE` grants. |
| Function access | `anon`: `get_public_event`, `get_public_results`. `authenticated`: `is_admin`, `admin_*`, each of which checks the admin allowlist. `service_role`: `verify_voter`, `cast_ballot`, `rate_limit_check`, `service_*`. |
| Admin auth | Supabase Auth email/password, session verified with the Auth server (`getUser`) on every page, action and route, plus the `admin_users` allowlist checked in the database. The proxy redirect is only a convenience. Session cookies are `httpOnly`, `SameSite=Lax` and `Secure` in production. |
| Voting codes | 12 symbols from a 32-character alphabet without 0/O/1/I (60 bits), generated with a CSPRNG. The database stores `HMAC-SHA-256(VOTER_CODE_HMAC_SECRET, code)` for lookup, plus an AES-256-GCM ciphertext (separate key) so admins can re-print unused codes. The ciphertext is wiped when a code is used or revoked. |
| Anonymity | `ballots` has only `id` (random UUID) and `event_id`: no voter reference, no timestamp. No foreign key links ballots or votes to voters or codes. Admins can only read aggregates; no function returns individual ballots. |
| Results confidentiality | `get_public_results` returns tallies only when the event is `REVEALED`. Before that, the public sees only the status and the number of ballots. |
| CSRF / origin | Vote and export endpoints require an `Origin` header matching the host or `NEXT_PUBLIC_APP_URL`, and `application/json` bodies (vote API). Server Actions re-check the origin in addition to Next.js's built-in check. Mutations are never GET. |
| Input validation | Strict Zod schemas (unknown keys such as `weight` are rejected) and re-validation inside the SQL functions. Request bodies are size-limited. |
| Rate limiting | Database-backed fixed windows keyed by HMACs, never raw IPs or identities (see below). |
| Secrets | The Supabase secret key (`sb_secret_`, or legacy service_role) and code secrets are server-only. The browser never talks to Supabase. |
| Logging | Server logs contain event names and outcome codes only; no names, USNs, faculty IDs, codes, selections or IPs. |
| Caching | API, `/admin`, `/vote` and `/success` responses are `no-store`; every Supabase request uses `cache: "no-store"`. |
| Headers | CSP, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, HSTS, strict referrer policy. |
| CSV injection | Exported cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'`. |

### Rate limiting on shared college Wi-Fi

Most voters will share one public IP, so per-IP limits are generous and the strict limits are per identity:

| Bucket | Default | Purpose |
| --- | --- | --- |
| `vote_ip` | 2000 requests / 10 min per IP | flood protection only (180 voters make about 400 requests) |
| `vote_fail_ip` | 200 failed attempts / 15 min per IP | brute force from one network |
| `vote_identity` | 20 requests / 15 min per USN or faculty ID | per-person request cap |
| `vote_fail_identity` | 8 failed attempts / 15 min per USN or faculty ID | code guessing for one identity |
| `admin_login_ip`, `admin_login_email` | 30 and 10 / 15 min | admin sign-in |

A locked-out identity does not affect other students behind the same IP. Override the defaults with the `RATE_LIMIT_*` variables in `.env.example`. With 60-bit codes, guessing a valid code is infeasible even without limits.

## Project structure

```
supabase/
  migrations/              schema, triggers, voting/admin functions, RLS + grants, storage, seed
  seed.sql                 same idempotent seed for `supabase db reset`
src/
  app/
    (public)/              /, /vote, /success, /results
    projector/             /projector
    admin/login/           /admin/login
    admin/(dashboard)/     /admin, voters, participants, codes (+ print), results, audit
    admin/actions.ts       admin Server Actions
    api/vote/{verify,submit}/  voting API (POST)
    api/public/status/     projector polling (GET)
    api/qr/                common voting QR code (GET)
    api/admin/...          code export (POST) and results export (GET)
  components/
    ui/                    shadcn/ui primitives
    vote/ admin/ results/ projector/ candidates/ site/   presentational components
  lib/
    domain/                types, constants, normalisation, CSV, error codes (shared)
    validation/            Zod schemas
    client/vote-api.ts     browser API client with safe retries
    server/                env, crypto, Supabase clients, voting + admin services, rate limits
  proxy.ts                 refreshes admin sessions, redirects signed-out admins
public/templates/eligible-voters-template.csv
scripts/                   load-test.ts, create-admin.ts, generate-secrets.mjs
tests/
  unit/                    pure TypeScript tests
  db/                      tests against a real PostgreSQL database (shim + migrations)
  e2e/local-gateway.mjs    local stand-in for the Supabase gateway (PostgREST)
```

## Supabase configuration

1. **Create a project** at [supabase.com](https://supabase.com) (region close to Bidar, for example Mumbai `ap-south-1`).
2. **Apply the migrations** (in filename order), using either:
   - the CLI: `npx supabase init` (keeps the existing `supabase/migrations`), `npx supabase link --project-ref <ref>`, then `npx supabase db push`; or
   - the SQL Editor: paste and run each file in `supabase/migrations/` in order.

   This creates the schema, the `participant-photos` storage bucket and its policies, and seeds the `freshers-2026` event with its 12 participants.
3. **API keys** (Dashboard → Connect, or Settings → API Keys): keep the `public` schema exposed in the Data API settings. Copy the project URL, the **publishable** key (`sb_publishable_...`) and a **secret** key (`sb_secret_...`) into `.env.local` as `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`. The legacy JWT keys still work under `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` as fallbacks, but Supabase is deprecating them.
4. **Auth settings** (Authentication → Sign In / Providers):
   - Email provider enabled.
   - **Disable "Allow new users to sign up"**: admins are created with the script below, and nobody else needs an account.
   - Set the Site URL to your Vercel URL.
5. **Create the first admin** (needs `.env.local` with the URL and secret key):
   ```bash
   npm run create-admin -- --email organiser@example.com
   ```
   This creates a pre-confirmed Auth user, prints a generated password once, and adds the user to `admin_users`. Pass `--password "..."` to choose one, or `--revoke` to remove access. Equivalent SQL for an existing Auth user:
   ```sql
   insert into public.admin_users (user_id, email)
   select id, lower(email) from auth.users where email = 'organiser@example.com'
   on conflict (user_id) do update set is_active = true;
   ```

## Local development

Prerequisites: Node.js 22+, a Supabase project (or the local stack described in [Testing](#testing)).

```bash
npm install
cp .env.example .env.local        # fill in the Supabase values
npm run secrets:generate          # paste both lines into .env.local
npm run dev                       # http://localhost:3000
```

Useful scripts: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run check` (all four).

## Vercel deployment

1. Push the repository to GitHub and import it in Vercel (framework preset: Next.js; build command `next build`; Node.js 22 or newer).
2. Add the environment variables from `.env.example` for Production (and Preview if used):
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (mark it Sensitive), `VOTER_CODE_HMAC_SECRET`, `VOTER_CODE_ENCRYPTION_KEY`, `NEXT_PUBLIC_APP_URL` (your production URL), `EVENT_SLUG=freshers-2026`, `ALLOW_TEST_EVENT_VOTING=false`.
   - The Vercel Supabase integration can fill in the Supabase variables.
   - Use the **same** code secrets everywhere that shares the database; changing them invalidates issued codes.
   - Do not point Preview deployments at the production database unless you intend to.
3. Deploy. `NEXT_PUBLIC_SUPABASE_URL` is read at build time for the CSP `img-src`, so redeploy after changing it.
4. After the first deploy, set `NEXT_PUBLIC_APP_URL` to the final domain (it is the QR code target) and redeploy.
5. Check `/` shows the event and `/admin/login` accepts your admin account.

Vercel sets `x-forwarded-for` / `x-real-ip` itself, so IP-based rate limits cannot be spoofed there. Behind another proxy, make sure it overwrites those headers.

## Event-day runbook

**Before voting (event in DRAFT)**
1. `/admin/participants`: enter the real names (and photos) of 5M1-3F3.
2. `/admin/voters`: import the eligible-voter CSV ([template](public/templates/eligible-voters-template.csv): `full_name,usn,faculty_id,semester`). Fix rejected rows and re-import; re-imports are idempotent.
3. Dashboard: keep **allowlist verification** enabled (recommended) and the maximum of 180 ballots, or change them now; they lock when voting opens.
4. `/admin/codes`: generate 180 codes, **Assign codes to all voters**, then **Print code slips** (each slip shows the voter's name and USN) or export the CSV. Hand slips out individually. Store printouts securely and delete exported files after printing.
5. Put `/projector` on the screen and download the QR code (PNG) for posters.
6. Optional rehearsal with a test event: `npm run load-test` (see below).

**During voting**
1. Dashboard → **Open voting** (requires participants, codes, and imported voters when the allowlist is on).
2. Watch the ballot count and participation on the dashboard (auto-refreshes) and `/projector`.
3. Lost slip: in `/admin/codes`, **Replace** the voter's unused code and print the replacement. A slip handed to the wrong person: **Revoke** it. Late eligible voter: import them and assign a new code.
4. A voter who sees "already submitted" has voted; the same USN cannot vote again with any code.

**Demos and rehearsals (reset)**
- Set `ALLOW_EVENT_RESET=true` and restart the server (or redeploy on Vercel). A **Demo reset** card appears on `/admin`.
- Type `RESET` and confirm. The event returns to DRAFT and all ballots and votes are erased, so the same USNs and faculty names can vote again. Candidate names, photos, settings and imported voters are kept; self-registered voters and used codes are removed. Each reset is recorded in the audit log (migration `20261204000800_demo_reset.sql`).
- **Set `ALLOW_EVENT_RESET=false` before the real ceremony**, so real votes cannot be erased by accident.

**After voting**
1. Dashboard → **Close voting** (irreversible; waits for ballots in progress).
2. `/admin/results`: check the integrity card (ballots = identities voted = codes used, votes = 4 × ballots) and review winners and ties. Ties are flagged and must be resolved by the organisers' own rule; the system never breaks ties.
3. **Publish official results**; they appear on `/results` and `/projector`. Export the CSV for the record.

## Testing

### Automated tests

```bash
# Unit tests only (no database needed)
npm run test:unit

# Everything, including database tests: needs a PostgreSQL 15+ server where the
# user can CREATE DATABASE. The suite creates a throwaway database, applies
# tests/db/supabase-shim.sql (Supabase roles, auth.uid(), storage tables,
# Supabase's default grants) plus every migration, and drops it afterwards.
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npm test
```

Database tests always use separate test events (`service_create_test_event`, slug `test-...`). They call the real voting service code against the real SQL functions, as the same roles PostgREST would use. Coverage includes:

- valid student and faculty ballots, invalid USN, unregistered identity with the allowlist on, identity/semester mismatch, self-registration with the allowlist off
- invalid, unknown, revoked and foreign codes; a code assigned to another voter
- duplicate USN with a different code, duplicate faculty ID, one code used by two identities
- incomplete, oversized, duplicate and cross-category ballots; client-supplied weights
- 25 concurrent duplicate submissions (exactly one accepted), concurrent retries with one idempotency key, 15 identities racing for one code
- **180 simultaneous unique voters → exactly 180 ballots and 720 votes**, then the 181st voter refused by the cap
- voting before opening, after closing and after publication; a burst of ballots racing a close; a deterministic test that CLOSE blocks until an open ballot transaction commits; idempotent retry after closing
- unauthorized and deactivated admins, anon/authenticated access to every table and voting RPC, ballots invisible to admins, schema check that ballots have no voter link or timestamp
- unpublished results hidden in DRAFT/OPEN/CLOSED, public payload free of voter data
- winner calculation, ties (2-way), zero-vote categories, CSV export
- immutability of ballots/votes/voted identities/used codes, deferred partial-ballot rejection, state machine, participant lock, append-only audit log
- CSV import errors, 180-code generation, assignment, decrypted export matching the stored HMAC, revoke and replace, dashboard statistics, open readiness checks
- rate limiting per identity without blocking others on the same IP, per-IP cap, HMAC-only keys
- TypeScript/SQL normalisation parity, seed data

### Load test (HTTP, against a deployment)

```bash
# On the target deployment set ALLOW_TEST_EVENT_VOTING=true temporarily.
npm run load-test -- --base-url https://your-app.vercel.app --voters 180
```

The script creates its own test event, imports 180 voters and codes, fires all 180 voters simultaneously (verify + submit, all from one IP like shared Wi-Fi), replays 20 duplicate attacks, closes the event, verifies ballots = 180, votes = 720, consistent counters and per-candidate tallies equal to what was submitted, then purges the test event (`--keep` to keep it). It needs `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY` and the two code secrets (same values as the app) in the environment or `.env.local`. Set `ALLOW_TEST_EVENT_VOTING=false` again afterwards.

### Fully local stack without Docker (optional)

For end-to-end HTTP testing without a Supabase project: run PostgreSQL 15+, apply `tests/db/supabase-shim.sql` and the migrations to a database, create an `authenticator` login role granted `anon, authenticated, service_role`, run [PostgREST](https://postgrest.org) on port 54401 with `jwt-secret` equal to `LOCAL_JWT_SECRET`, then `node tests/e2e/local-gateway.mjs` (serves `/rest/v1` on port 54400; `--jwt` prints matching anon/service_role keys). Point `NEXT_PUBLIC_SUPABASE_URL` at `http://localhost:54400`. Supabase Auth is not emulated, so admin sign-in needs a real project.

## Voting API

Both endpoints are `POST`, require `Content-Type: application/json` and a same-origin `Origin` header, and return `no-store` JSON.

`POST /api/vote/verify` checks identity and code without reserving anything:

```json
{ "voterType": "STUDENT", "fullName": "Asha K", "usn": "3GN23IC001", "semester": 3, "code": "ABCD-EFGH-JKMN" }
{ "voterType": "FACULTY", "fullName": "Dr. Meera Rao", "facultyId": "GNDF101", "code": "ABCD-EFGH-JKMN" }
```

`POST /api/vote/submit` takes the same fields plus `selections` (one participant id per category) and `idempotencyKey` (a UUID the client reuses for retries). Success:

```json
{ "ok": true, "status": "RECORDED", "confirmation": "FR26-3BF7-5C0C-9B9D", "submittedAt": "..." }
```

`status` is `ALREADY_RECORDED` for a retry of a submission that already succeeded. Errors: `{ "ok": false, "error": "<CODE>", "message": "..." }` with `INVALID_REQUEST` 400, `FORBIDDEN_ORIGIN` 403, `EVENT_NOT_FOUND` 404, `EVENT_NOT_OPEN` 409, `INVALID_USN` / `INVALID_FACULTY_ID` / `INVALID_SEMESTER` / `INVALID_NAME` 422, `INVALID_CODE` 403, `NOT_ELIGIBLE` / `IDENTITY_MISMATCH` 403, `CODE_NOT_FOR_IDENTITY` 403, `ALREADY_VOTED` / `CODE_ALREADY_USED` 409, `INVALID_BALLOT` 422, `BALLOT_LIMIT_REACHED` 409, `RATE_LIMITED` 429 (with `Retry-After`), `SERVER_BUSY` 503 (safe to retry), `SERVER_ERROR` 500.

## Replacing the UI

- Pages in `src/app` are thin: they load data through `src/lib/server/*` and render components.
- Components in `src/components/{vote,admin,results,projector}` are presentational and receive plain props typed in `src/lib/domain/types.ts` / `src/components/vote/types.ts`.
- The voting flow state machine is `src/components/vote/vote-flow.tsx`; it only depends on `src/lib/client/vote-api.ts` (the HTTP contract above).
- Admin forms call Server Actions in `src/app/admin/actions.ts`, which return `{ status, message, details }`.
- A redesign can replace `src/components/**` and `src/app/**/page.tsx` freely; keep `src/lib`, the route handlers, `actions.ts` and the SQL untouched.

## Known limitations

- **Forensic linkability.** The schema stores no voter-to-ballot link, but a ballot is written in the same transaction that marks the voter, so someone with direct superuser access to the database (or its WAL/backups) could correlate them through transaction metadata or physical row order. The admin UI and API cannot. Restrict database access accordingly.
- **Allowlist matching** uses identity number, voter type and (for students) semester. Typed names are not compared, to avoid rejecting voters over spelling differences.
- **State machine is strictly forward.** Closing voting cannot be undone; there is no re-open.
- **Ties are reported, not broken.**
- **Admin re-printing** relies on `VOTER_CODE_ENCRYPTION_KEY`; if it is lost or rotated, unused codes cannot be shown again and must be revoked and replaced.
- **CSP** allows inline scripts (`'unsafe-inline'`) because the app does not use nonces.
- **Not yet verified against a hosted Supabase project.** The migrations, functions and voting API were tested on PostgreSQL 15 with a Supabase shim and a local PostgREST; Supabase Auth sign-in, Storage uploads and Vercel were not exercised because no project credentials were available.
