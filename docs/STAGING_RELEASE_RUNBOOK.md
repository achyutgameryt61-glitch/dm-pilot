# DM Pilot tenant staging and release runbook

**Status:** preparation only. This document does not authorize merging, deployment, production migration, or live message sending.

## Deployment boundary

- The existing Render production service remains the single-owner installation.
- The customer/tenant implementation exists on the unmerged branch `security/tenant-account-isolation`.
- Deploy that branch only to a **separate staging web service and a separate staging PostgreSQL database**. Do not repoint, overwrite, or reuse the production service/database.
- Use disposable staging customer accounts and a dedicated Instagram professional test account. Do not connect a personal or customer production account during initial validation.
- Keep automation disabled while configuring and validating authentication, storage, webhooks, and email.

## Current Render workspace snapshot (read-only, 2027-01-02)

The connected Render workspace was inspected without changing any resources:

- Its existing `dm-pilot` web service is on the Free plan, in Singapore, and tracks `core/webhook-security-hardening` with auto-deploy on commit. Its build command is `npm install && npm run db:migrate`; its start command is `npm start`. This is the old single-owner service, not the tenant branch.
- The workspace lists one available `dm-pilot-db` PostgreSQL instance on the Free plan in Singapore. Render reports its expiry as **2027-01-30**. Its current IP allow-list includes `0.0.0.0/0`, which should be reviewed and narrowed where the connection architecture permits.
- Render documents that only one Free PostgreSQL database can be active per workspace; Free databases have 1 GB storage, expire 30 days after creation, do not include backups, and have a 14-day upgrade grace period after expiry before deletion. The database currently listed in this workspace is therefore not a durable long-term production datastore. See [Render Free instance limits](https://render.com/docs/free) and [Render Free PostgreSQL details](https://render.com/hosting/postgresql).
- Free Render web services spin down after 15 minutes without inbound traffic and have an ephemeral local filesystem; keep PostgreSQL for persistent data and plan around cold starts. See [Render Free instance limits](https://render.com/docs/free).
- No tenant-enabled staging service or separate staging database was created. The existing service and database were not modified.

**Low-cost staging database options:** a second Free Render PostgreSQL instance cannot be added to this same workspace while its current Free database remains active. Options to evaluate are (a) upgrade/create a dedicated paid Render staging Postgres, (b) use a separately authorized Render workspace if available, or (c) use a separate free PostgreSQL provider for staging only. For example, Neon currently documents a $0 Free plan with 1 GB per project, 100 compute-hours/project/month and 5 GB egress; compute scales to zero after inactivity, so it is suitable for temporary CI/staging but not an uptime-backed production database. Supabase Free currently offers 500 MB per project and can pause projects after one week of low activity. Compare the limitations before choosing: [Neon plans](https://neon.com/docs/introduction/plans), [Supabase Free Postgres](https://supabase.com/kb/faqs/platform/free-postgres-for-side-projects). No external database has been created or connected.


## Staging service setup

1. Create a new PostgreSQL database reserved for DM Pilot staging. Record its connection URL privately. Do not copy production customer data or Meta access tokens into staging.
2. Create a new Node web service from this repository and set its deploy branch to `security/tenant-account-isolation`.
3. Use `npm ci` as the build/install command and `npm start` as the start command.
4. Configure the environment variables below privately in the staging service. Never paste secret values into chat, source control, screenshots, or build logs.
5. Run `npm run staging:check` in the staging service shell before migrating or connecting an Instagram account. It reports setting names only, rejects the known production app origin, requires customer email delivery configuration, and warns (without failing) when `AI_API_KEY` is absent as expected during initial setup. Fix every reported error before continuing.
6. Apply migrations to the staging database with `npm run db:migrate`. Run this only against the verified staging database URL. Prefer the platform's supported pre-deploy/one-off command; otherwise use a private one-off shell session and verify the target database first.
7. Check `/health/live` and `/health/ready`. The ready endpoint must confirm PostgreSQL availability before testing customer flows.

## Required staging environment

Set these values privately in the staging service:

| Variable | Staging requirement |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Dedicated staging PostgreSQL URL only |
| `SESSION_SECRET` | At least 32 random bytes; unique to staging |
| `TOKEN_ENCRYPTION_KEY` | Exactly 32 random bytes encoded as 64 hexadecimal characters; unique to staging and backed up securely |
| `APP_ORIGIN` | Exact HTTPS origin of the staging dashboard, no path |
| `INSTAGRAM_APP_ID` | Instagram App ID from Instagram Business Login settings |
| `INSTAGRAM_APP_SECRET` | Server-side Instagram App Secret from Instagram Business Login settings |
| `INSTAGRAM_REDIRECT_URI` | Exact `APP_ORIGIN/auth/meta/callback` URL registered in Instagram Business Login settings |
| `INSTAGRAM_GRAPH_VERSION` | Instagram Graph API version, strict `vNN.N` form (default `v27.0`) |
| `META_VERIFY_TOKEN` | At least 32 characters; private random webhook verification token |
| `LEGACY_OWNER_LOGIN` | Exactly `false` for a fresh staging database |
| `RESEND_API_KEY` | Resend API key for controlled tester verification and password-recovery emails |
| `EMAIL_FROM` | Single-line sender identity on a domain verified with Resend |

Keep `DATABASE_SSL_REJECT_UNAUTHORIZED=true` (or the default), and do not set `DATABASE_SSL=disable`. Do not disable certificate verification to make a database connection work. Fix the database provider's TLS configuration instead.

## Email and AI worker activation

**Customer email worker:** a verified `RESEND_API_KEY` and `EMAIL_FROM` sender are required for tester registration, verification resend, and password recovery. The `npm run staging:check` preflight requires both values. The email worker also requires `DATABASE_URL`, `TOKEN_ENCRYPTION_KEY`, and `APP_ORIGIN`. Before inviting testers, confirm delivery to a controlled mailbox and test resend/reset links, expiry, one-time use, retry, and worker-restart recovery.

**AI worker:** `npm start` starts the AI worker only when `DATABASE_URL`, `TOKEN_ENCRYPTION_KEY`, and `AI_API_KEY` are present. Keep `AI_API_KEY` absent during the first staging setup so the worker does not start; the preflight reports this as a notice, not an error. Add it only for a supervised test with an explicitly connected test Instagram account and automation still disabled until final send checks are ready.

Workers are separate processes supervised by `scripts/start-all.js`. Do not start an additional copy of either worker unless you intentionally configure and monitor a multi-worker deployment.

## Staging validation sequence

1. Confirm migrations 001–020 applied successfully and the service is using the staging database.
2. Confirm health and readiness endpoints, session persistence across restart, HTTPS cookies, and that no startup configuration warning is being mistaken for readiness.
3. Test customer registration with a verified sender, email verification, login, logout, verification resend, password-reset request, one-time reset completion, and session invalidation.
4. Create two disposable customer users. Connect a separate test Instagram professional account to each workspace if Meta test access permits. Verify each user sees only their own accounts, inbox, analytics, settings, instructions, and automation state. Try cross-tenant ID guessing and confirm no data leaks.
5. Confirm webhook app-level `messages` subscription and account-level subscription. Verify signature rejection for invalid webhook requests and durable inbox persistence for valid test messages.
6. Test the native app against the staging API explicitly:
   `-PDM_PILOT_API_BASE_URL=https://YOUR-STAGING-HOST`.
   The Android Gradle default is intentionally non-routable (`https://configure-staging-api.invalid`) for compile-only CI builds. A runnable APK must set the verified staging origin explicitly. Do not point customer builds at the existing single-owner Render service.
7. Test AI reply generation without sending first. Then, only with a dedicated test account, verify the final database send reservation, automation toggle, expired-token rejection, and 24-hour Instagram reply-window enforcement.
8. Test worker interruption/restart and confirm queue lease recovery, bounded retries, idempotent email delivery, and no duplicate Instagram sends after ambiguous provider outcomes.
9. Capture test evidence and have a second person independently review tenant isolation, auth/session handling, webhook handling, and the threat model even though CodeQL currently reports zero findings.

## Android signing and device release checks

- The current CI Release variant is an unsigned compile check unless the app owner supplies all four protected signing values. It is not a customer-ready APK.
- Create and retain the production keystore under the app owner's control, keep a verified offline backup, and configure it only as protected GitHub Actions secrets: `DM_PILOT_RELEASE_KEYSTORE_BASE64`, `DM_PILOT_RELEASE_STORE_PASSWORD`, `DM_PILOT_RELEASE_KEY_ALIAS`, and `DM_PILOT_RELEASE_KEY_PASSWORD`.
- Never commit a keystore or expose its password in chat or logs. Do not distribute debug-signed or unsigned artifacts.
- Build the release APK against the verified staging API first, install it on the target Vivo Android device, and verify login, account selection, refresh, inbox pagination, logout, and account-switch privacy. Rebuild against the approved production API only after production cutover is explicitly authorized.

## Production cutover gates

Do not merge PR #6, change the Render production service, run production migrations, turn on live automation, or publish an APK until all of the following are complete:

- Staging validation above passes and is reviewed.
- A production database backup has been created and a restore has been rehearsed. Understand the impact of migrations 010–020 before applying them to any existing database; do not assume a code rollback automatically reverses schema/data changes.
- Migration 020 is an intentional credential cutover: it marks existing Unified Login accounts as legacy/inactive, clears their old encrypted/Page credentials, disables their automation, and preserves their workspace, account row, reply instructions and inbox history. Each existing account must reconnect through Instagram Login before it can be used again; the same canonical Instagram account ID reactivates the same row. Validate this on staging before production.
- Production `TOKEN_ENCRYPTION_KEY` is securely backed up and a documented recovery/rotation plan exists. Pending encrypted request/outbox rows must be drained or handled before key rotation.
- Real Resend sender-domain delivery and worker recovery have passed.
- Production Meta app permissions, webhook configuration, Business Verification, App Review, and any required Advanced Access are confirmed for the intended customer scope.
- A stable owner-controlled Android signing key is configured and backed up.
- Both push and pull-request CodeQL analyses report zero findings after the session-bound synchronizer-token CSRF fix. Still complete an independent security assessment before public customer onboarding; a zero-finding static scan is not a certification.
- An independent security review and the applicable legal/privacy review are completed for external customer onboarding.
- The app owner explicitly approves the exact merge, deployment, migration, automation, and release steps.

## Rollback principle

Keep the existing production service and database untouched during staging. If staging fails, stop or remove only the staging service and staging database after preserving logs needed for debugging. For a future production deployment, take a verified database backup first and define a restore/rollback plan before applying migrations. Do not improvise reverse SQL against customer data or repoint the native app to a backend with a mismatched schema.
