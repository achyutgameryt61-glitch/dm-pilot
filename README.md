# DM Pilot — Instagram AI Reply

DM Pilot is an early-stage Instagram professional-account messaging app with a native Android client and web dashboard. The deployed Render service has not been updated with the customer-tenant draft. The customer-account and tenant-isolation work is being reviewed on an unmerged branch; it is not live production functionality. Live Instagram automation remains separately gated.

## Current backend foundation
- Meta Unified Login authorization using a Facebook Login for Business `config_id`.
- OAuth state validation and server-side authorization-code exchange.
- Instagram account discovery through `/me/assigned_instagram_accounts`.
- No Facebook Page lookup is required; Unified Login shares Instagram professional-account assets directly with the business integration system user.
- On successful login, DM Pilot subscribes each shared Instagram professional account to `messages` and `messaging_postbacks` using the Unified Login system-user access token.
- PostgreSQL storage for connected accounts and reply instructions.
- AES-256-GCM encryption for Instagram Unified Login access tokens at rest.
- Meta webhook signature verification, PostgreSQL-backed OAuth sessions, and a durable webhook-event deduplication table.
- A durable PostgreSQL webhook inbox: verified text DMs are queued before Meta receives HTTP 200, and duplicate message IDs are ignored. Webhook batches are limited to 500 events; larger batches receive a retryable error rather than being silently truncated.
- Inbox history is stored without an application-level record cap and is browsed through cursor-based pages, so the dashboard can load older messages in batches instead of truncating history.
- Concurrency-safe inbox leasing, completion, crash recovery, and bounded retries with exponential backoff for AI-processing failures. Every claim carries an attempt number, and state transitions are fenced against stale workers so an expired worker cannot overwrite a newer claim. Missing or undecryptable Instagram Unified Login credentials are marked as a terminal configuration failure and require reconnecting, rather than being pointlessly retried.
- An OpenAI-compatible reply generator that applies account instructions while treating incoming DMs as untrusted content; AI requests have a 20-second timeout.
- An Instagram text Send API client using the Instagram professional account ID and Unified Login system-user access token on `graph.facebook.com`, with bearer-token auth and a standard 24-hour reply-window guard.
- Send attempts are reserved before calling Meta; ambiguous send outcomes are not automatically retried, reducing duplicate-reply risk.
- A separately started worker (`npm run start:worker`) that processes queued DMs only when the account's `automation_enabled` setting is true; that setting defaults to false.
- Durable encrypted intake for registration, legacy claim, verification-resend, and password-reset requests: the API stores each command before acknowledging it, without looking up whether the email exists. Password/email payloads are encrypted and scrubbed after processing; a leased worker recovers interrupted requests and transactionally creates the customer/token/outbox rows. The same worker then drains the encrypted email outbox with bounded retries and provider idempotency keys.
- A migration runner that applies numbered SQL migrations once, with transaction and rollback support.
- Automated replies remain disabled until webhook delivery, message handling, AI generation, sending, and end-to-end tests are complete.

## Requirements
- Node.js 20+
- PostgreSQL database
- Meta app configured for Instagram API with Unified Login and a System-user access token configuration
- HTTPS callback URL registered in Meta

## Environment
Copy `.env.example` to `.env` and configure:
- `META_APP_ID` and `META_APP_SECRET`: Meta app credentials (never put these in Android/frontend code).
- `META_CONFIG_ID`: Facebook Login for Business configuration ID used by Instagram Unified Login. Configure the system-user token to share the Instagram professional account and grant `instagram_basic` and `instagram_manage_messages`. A linked Facebook Page and `pages_*` permissions are not required.
- `META_REDIRECT_URI`: exact callback URL `https://YOUR_HOST/auth/meta/callback`; in production it must match `APP_ORIGIN` plus `/auth/meta/callback` exactly.
- `APP_ORIGIN`: exact public origin (for example `https://YOUR_HOST`, with no path) used to validate same-origin dashboard POST requests; required and HTTPS-only in production.
- `META_VERIFY_TOKEN`: private random string used for webhook verification.
- `DATABASE_URL`: PostgreSQL connection string. TLS certificate verification is enabled by default; use `DATABASE_SSL=disable` only for a trusted local connection, or `DATABASE_SSL_REJECT_UNAUTHORIZED=false` only when a trusted hosting provider requires it.
- `DB_POOL_MAX`: maximum simultaneous PostgreSQL connections per running process (default `5`, allowed `1`–`20`). The web server, AI worker, and email worker each create their own pool, so total possible connections are the per-process limit multiplied by the number of running processes/instances. This setting never limits stored accounts, messages, or inbox history; keep the combined total within your database provider's connection allowance. Database statements are bounded to 15 seconds, and idle transactions to 30 seconds, so stuck queries cannot hold application resources indefinitely.
- `TOKEN_ENCRYPTION_KEY`: exactly 64 hexadecimal characters (32 random bytes). Keep it secret and back it up securely; losing it makes stored tokens unreadable.
- `SESSION_SECRET`: long random secret (at least 32 bytes in production) used to sign server-side session cookies.
- `LEGACY_OWNER_LOGIN` and `APP_OWNER_PASSWORD_HASH`: keep `LEGACY_OWNER_LOGIN=true` only while the original private owner must sign in to claim/migrate the legacy workspace. In that mode, provide an `APP_OWNER_PASSWORD_HASH` generated with `npm run owner:hash` in a private terminal; the command masks password input. Store only the salted scrypt hash in the hosting environment, never the password in source control. Normal customer access uses individual customer email/password accounts, not the shared owner password. After the legacy migration is complete and verified, the owner login can be disabled with `LEGACY_OWNER_LOGIN=false`; do not do this before the original workspace is safely claimed. Disabling the flag blocks existing legacy-owner sessions too; rotate `SESSION_SECRET` at the same time to invalidate their stored cookies. To change the owner password, replace the hash and rotate `SESSION_SECRET` to invalidate existing sessions.
- `META_GRAPH_VERSION`: Graph API version supported by your Meta app, in the strict `vNN.N` format (default in code is `v27.0`); invalid values stop the server and worker at startup.
- `RESEND_API_KEY` and `EMAIL_FROM`: server-side customer account email delivery for registration verification, verification resend, and password recovery. Configure and verify a sender accepted by Resend. The separate email request/outbox worker also requires `DATABASE_URL`, `TOKEN_ENCRYPTION_KEY`, and `APP_ORIGIN`; optional `EMAIL_WORKER_POLL_MS` controls its bounded poll interval. These values are never sent to web or Android clients.
- `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`: private AI provider settings; never expose the key to the Android app. Provider URLs must use HTTPS (HTTP is allowed only for localhost development) and cannot include embedded credentials, query parameters, or fragments. AI calls time out after 60 seconds.
- Unified Login uses `graph.facebook.com` with the Instagram professional account ID; it does not use Page IDs or `graph.instagram.com`.

## Meta webhook configuration
- In the Meta App Dashboard, configure the Instagram messaging webhook field `messages` for the app's Instagram webhook subscription and use the HTTPS callback `/webhook` with the same verify token as `META_VERIFY_TOKEN`.
- During Unified Login, DM Pilot attempts an account-level subscription to `messages` and `messaging_postbacks` for each shared Instagram professional account.
- Meta sends notifications only when the app-level Instagram webhook fields and the Instagram-account subscription are both active. Confirm the app-level configuration in Meta; a successful account subscription alone is not proof that webhook delivery is live.

Do not commit real secrets or share them in chat, screenshots, or source files.

## Setup
1. Install the exact locked dependencies: `npm ci`.
2. Apply the database schema: `npm run db:migrate`.
3. Start DM Pilot with `npm start`. The start supervisor launches the web server and, when configured, separate AI and customer-email outbox workers as child processes in the same service. The email worker can be started alone with `npm run start:email-worker`.
4. Open the app over HTTPS and use the connect flow.

## Deployment and release limitations
- The deployed Render service remains on the previous single-owner/base implementation. The customer-account and tenant-isolation draft has not been merged or deployed; do not onboard unrelated customers to the live service.
- The tenant draft is intended to support one shared service with separate customer logins and private workspaces, but it is not yet approved for external customer use.
- The database, Meta credentials, encryption key, session secret, and email-provider configuration must be set before customer accounts or OAuth can be used.
- The AI worker is a separate child process; it requires `DATABASE_URL`, `TOKEN_ENCRYPTION_KEY`, and `AI_API_KEY`. It records a heartbeat and processes eligible messages, but sends only when that Instagram account's automation setting is explicitly enabled. Keep every account's automation disabled until webhook delivery, account subscription, AI generation, send behavior, and end-to-end checks are verified.
- The customer-email worker is separate from the AI worker and requires `DATABASE_URL`, `TOKEN_ENCRYPTION_KEY`, `RESEND_API_KEY`, `EMAIL_FROM`, and `APP_ORIGIN`. It first drains encrypted intake requests (including temporary registration passwords), then sends queued verification/reset emails. Both queues use expiring leases and bounded retries; request payloads are scrubbed after processing and email payloads are scrubbed after terminal delivery; resend/reset outbox jobs are unique per source request ID, and Resend sends reuse stable environment-scoped idempotency keys. Configure a verified sender domain and test verification/reset delivery before customer onboarding. Do not start duplicate supervised workers unless you intentionally configure and monitor a multi-worker deployment.
- Android CI can compile an unsigned Release variant when no user-owned signing keystore is configured. Unsigned CI artifacts are test-only. Stable release signing and end-to-end device verification are still required.
- The native Android build currently defaults to the existing single-owner Render API. Customer sign-in and registration in the tenant draft will not work against that production service; only after a separately approved tenant-backend staging deployment should a native build be pointed at its verified HTTPS origin with `-PDM_PILOT_API_BASE_URL=...`.
- Meta App Review, Business Verification, and Advanced Access may be required before onboarding accounts outside app-role testers.
- Hosting/database providers may have free-tier limits, sleep behavior, or expiration policies; verify retention before storing real customer data.

## Staging and release runbook

Before deploying the tenant draft anywhere, follow [`docs/STAGING_RELEASE_RUNBOOK.md`](docs/STAGING_RELEASE_RUNBOOK.md). It covers a separate staging service/database, exact environment requirements, migrations, email and worker validation, Android signing, and production cutover gates. Do not reuse or modify the existing single-owner Render production service during staging.

## Customer-tenant architecture draft

The unmerged branch `security/tenant-account-isolation` adds customer registration and login, tenant-scoped account/inbox/settings/analytics access, email verification and password recovery, native session isolation, and cross-tenant integration tests. See [the account-isolation implementation and release gates](docs/ACCOUNT_ISOLATION.md). These changes are not live on the deployed Render service.

## Hosting health checks
- `GET /health/live` returns HTTP 200 while the Node.js process is running.
- `GET /health/ready` returns HTTP 200 only when PostgreSQL accepts a lightweight query; otherwise it returns HTTP 503 without exposing connection details.
- Run `npm run db:migrate` as a release step before starting the web process, AI worker, and customer-email worker.

## Tests
Run `npm test`. GitHub Actions runs backend regression tests with PostgreSQL for the draft/core pull-request workflow and Android unit tests, lint, Debug build, and Release compile checks when native Android files change. Always check the latest commit's workflow result; a pass on an older commit does not verify newer changes.

Official Meta documentation:
https://developers.facebook.com/docs/instagram-platform/
