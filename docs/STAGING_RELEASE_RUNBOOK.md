# DM Pilot tenant staging and release runbook

**Status:** preparation only. This document does not authorize merging, deployment, production migration, or live message sending.

## Deployment boundary

- The existing Render production service remains the single-owner installation.
- The customer/tenant implementation exists on the unmerged branch `security/tenant-account-isolation`.
- Deploy that branch only to a **separate staging web service and a separate staging PostgreSQL database**. Do not repoint, overwrite, or reuse the production service/database.
- Use disposable staging customer accounts and a dedicated Instagram professional test account. Do not connect a personal or customer production account during initial validation.
- Keep automation disabled while configuring and validating authentication, storage, webhooks, and email.

## Staging service setup

1. Create a new PostgreSQL database reserved for DM Pilot staging. Record its connection URL privately. Do not copy production customer data or Meta access tokens into staging.
2. Create a new Node web service from this repository and set its deploy branch to `security/tenant-account-isolation`.
3. Use `npm ci` as the build/install command and `npm start` as the start command.
4. Before the web service handles traffic, apply the migrations to the staging database with `npm run db:migrate`. Run this only against the verified staging database URL. Prefer the platform's supported pre-deploy/one-off command; otherwise use a private one-off shell session and verify the target database first.
5. Configure the environment variables below. Never paste secret values into chat, source control, screenshots, or build logs.
6. Check `/health/live` and `/health/ready`. The ready endpoint must confirm PostgreSQL availability before testing customer flows.

## Required staging environment

Set these values privately in the staging service:

| Variable | Staging requirement |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Dedicated staging PostgreSQL URL only |
| `SESSION_SECRET` | At least 32 random bytes; unique to staging |
| `TOKEN_ENCRYPTION_KEY` | Exactly 32 random bytes encoded as 64 hexadecimal characters; unique to staging and backed up securely |
| `APP_ORIGIN` | Exact HTTPS origin of the staging dashboard, no path |
| `META_APP_ID` | Meta app ID permitted for staging testing |
| `META_APP_SECRET` | Server-side Meta app secret |
| `META_CONFIG_ID` | Meta Unified Login configuration ID |
| `META_REDIRECT_URI` | Exact `APP_ORIGIN/auth/meta/callback` URL registered in Meta |
| `META_VERIFY_TOKEN` | Private random webhook verification token |
| `META_GRAPH_VERSION` | Supported Meta Graph version, strict `vNN.N` form |
| `LEGACY_OWNER_LOGIN` | `false` for a fresh staging database; do not enable a legacy owner account unless a controlled migration test explicitly requires it |

Keep `DATABASE_SSL_REJECT_UNAUTHORIZED=true` (or the default). Do not disable certificate verification to make a database connection work. Fix the database provider's TLS configuration instead.

## Optional services — enable only when ready to test them

**Customer email worker:** registration, verification resend, and password reset require a working sender. Configure `RESEND_API_KEY` and a verified `EMAIL_FROM` sender. The email worker also requires `DATABASE_URL`, `TOKEN_ENCRYPTION_KEY`, and `APP_ORIGIN`. Confirm delivery to a controlled test mailbox and test resend/reset links, expiry, one-time use, retry, and worker-restart recovery before accepting real customers.

**AI worker:** `npm start` starts the AI worker only when `DATABASE_URL`, `TOKEN_ENCRYPTION_KEY`, and `AI_API_KEY` are present. Keep `AI_API_KEY` absent during the first staging setup so the worker does not start. Add it only for a supervised test with an explicitly connected test Instagram account and automation still disabled until final send checks are ready.

Workers are separate processes supervised by `scripts/start-all.js`. Do not start an additional copy of either worker unless you intentionally configure and monitor a multi-worker deployment.

## Staging validation sequence

1. Confirm migrations 001–017 applied successfully and the service is using the staging database.
2. Confirm health and readiness endpoints, session persistence across restart, HTTPS cookies, and that no startup configuration warning is being mistaken for readiness.
3. Test customer registration with a verified sender, email verification, login, logout, verification resend, password-reset request, one-time reset completion, and session invalidation.
4. Create two disposable customer users. Connect a separate test Instagram professional account to each workspace if Meta test access permits. Verify each user sees only their own accounts, inbox, analytics, settings, instructions, and automation state. Try cross-tenant ID guessing and confirm no data leaks.
5. Confirm webhook app-level `messages` subscription and account-level subscription. Verify signature rejection for invalid webhook requests and durable inbox persistence for valid test messages.
6. Test the native app against the staging API explicitly:
   `-PDM_PILOT_API_BASE_URL=https://YOUR-STAGING-HOST`.
   Do not rely on the Android build's current default API URL, which points to the existing single-owner Render service.
7. Test AI reply generation without sending first. Then, only with a dedicated test account, verify the final database send reservation, automation toggle, expired-token rejection, and 24-hour Instagram reply-window enforcement.
8. Test worker interruption/restart and confirm queue lease recovery, bounded retries, idempotent email delivery, and no duplicate Instagram sends after ambiguous provider outcomes.
9. Capture test evidence and have a second person review tenant isolation, auth/session handling, webhook handling, and the remaining CodeQL CSRF-related alert.

## Android signing and device release checks

- The current CI Release variant is an unsigned compile check unless the app owner supplies all four protected signing values. It is not a customer-ready APK.
- Create and retain the production keystore under the app owner's control, keep a verified offline backup, and configure it only as protected GitHub Actions secrets: `DM_PILOT_RELEASE_KEYSTORE_BASE64`, `DM_PILOT_RELEASE_STORE_PASSWORD`, `DM_PILOT_RELEASE_KEY_ALIAS`, and `DM_PILOT_RELEASE_KEY_PASSWORD`.
- Never commit a keystore or expose its password in chat or logs. Do not distribute debug-signed or unsigned artifacts.
- Build the release APK against the verified staging API first, install it on the target Vivo Android device, and verify login, account selection, refresh, inbox pagination, logout, and account-switch privacy. Rebuild against the approved production API only after production cutover is explicitly authorized.

## Production cutover gates

Do not merge PR #6, change the Render production service, run production migrations, turn on live automation, or publish an APK until all of the following are complete:

- Staging validation above passes and is reviewed.
- A production database backup has been created and a restore has been rehearsed. Understand the impact of migrations 010–017 before applying them to any existing database; do not assume a code rollback automatically reverses schema/data changes.
- Production `TOKEN_ENCRYPTION_KEY` is securely backed up and a documented recovery/rotation plan exists. Pending encrypted request/outbox rows must be drained or handled before key rotation.
- Real Resend sender-domain delivery and worker recovery have passed.
- Production Meta app permissions, webhook configuration, Business Verification, App Review, and any required Advanced Access are confirmed for the intended customer scope.
- A stable owner-controlled Android signing key is configured and backed up.
- The remaining CodeQL warning at the Express session middleware has been manually reviewed; do not mark it harmless merely because the workflow passed.
- An independent security review and the applicable legal/privacy review are completed for external customer onboarding.
- The app owner explicitly approves the exact merge, deployment, migration, automation, and release steps.

## Rollback principle

Keep the existing production service and database untouched during staging. If staging fails, stop or remove only the staging service and staging database after preserving logs needed for debugging. For a future production deployment, take a verified database backup first and define a restore/rollback plan before applying migrations. Do not improvise reverse SQL against customer data or repoint the native app to a backend with a mismatched schema.
