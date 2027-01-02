# DM Pilot — Instagram AI Reply

DM Pilot is an early-stage Instagram professional-account messaging app. The dashboard and backend are deployed on Render; live Instagram automation remains gated pending production webhook delivery and end-to-end reply verification.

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
- `DB_POOL_MAX`: maximum simultaneous PostgreSQL connections per running process (default `5`, allowed `1`–`20`). The web server and separate worker each create their own pool, so total possible connections are the per-process limit multiplied by the number of running processes/instances. This setting never limits stored accounts, messages, or inbox history; keep the combined total within your database provider's connection allowance. Database statements are bounded to 15 seconds, and idle transactions to 30 seconds, so stuck queries cannot hold application resources indefinitely.
- `TOKEN_ENCRYPTION_KEY`: exactly 64 hexadecimal characters (32 random bytes). Keep it secret and back it up securely; losing it makes stored tokens unreadable.
- `SESSION_SECRET`: long random secret used to sign session cookies.
- `APP_OWNER_PASSWORD_HASH`: required in production. Generate a salted scrypt hash with `npm run owner:hash` in a private terminal; the command masks password input. Store only the resulting hash in the hosting environment, never the password in source control. DM Pilot requires the owner password before dashboard APIs or Meta OAuth are available. Login attempts are rate-limited per server process; use one app instance per buyer installation as documented in the customer ownership plan. To change the owner password, generate a new hash and replace the environment value. To immediately invalidate all existing owner sessions after a password change or suspected compromise, also rotate `SESSION_SECRET` and restart the service.
- `META_GRAPH_VERSION`: Graph API version supported by your Meta app, in the strict `vNN.N` format (default in code is `v27.0`); invalid values stop the server and worker at startup.
- `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`: private AI provider settings; never expose the key to the Android app. Provider URLs must use HTTPS (HTTP is allowed only for localhost development) and cannot include embedded credentials, query parameters, or fragments. AI calls time out after 20 seconds.
- Unified Login uses `graph.facebook.com` with the Instagram professional account ID; it does not use Page IDs or `graph.instagram.com`.

## Meta webhook configuration
- In the Meta App Dashboard, configure the Instagram messaging webhook field `messages` for the app's Instagram webhook subscription and use the HTTPS callback `/webhook` with the same verify token as `META_VERIFY_TOKEN`.
- During Unified Login, DM Pilot attempts an account-level subscription to `messages` and `messaging_postbacks` for each shared Instagram professional account.
- Meta sends notifications only when the app-level Instagram webhook fields and the Instagram-account subscription are both active. Confirm the app-level configuration in Meta; a successful account subscription alone is not proof that webhook delivery is live.

Do not commit real secrets or share them in chat, screenshots, or source files.

## Setup
1. Install dependencies: `npm install`.
2. Apply the database schema: `npm run db:migrate`.
3. Start the server: `npm start`.
4. Open the app over HTTPS and use the connect flow.

## Important limitations
- This branch is configured for deployment to the live Render service. Verify the latest Render deploy before relying on a change.
- The database and secrets must be configured before OAuth can save accounts.
- Multiple shared Instagram accounts are stored; the backend exposes an account-selection endpoint.
- The worker is a separate process and is not started by the web server. It requires DATABASE_URL, TOKEN_ENCRYPTION_KEY, and AI_API_KEY. Do not start it until Meta webhook delivery, account-level subscription, AI generation, and real-account end-to-end behavior are verified. Automation remains false by default.
- Meta app review / business verification and Advanced Access may be required for accounts outside app-role testers.
- Hosting/database providers may have free-tier limits, sleep behavior, or expiration policies; verify retention before using real customer data.


- **Not yet a multi-customer SaaS:** the current schema stores one shared record per Instagram account ID and does not include a separate DM Pilot user identity or account-ownership relationship. Session account selection limits what a browser session can select, but it is not a durable tenant-ownership boundary. Do not offer this branch as a shared hosted service for unrelated customers until app-user authentication, explicit account ownership, tenant-scoped queries, and cross-tenant tests are implemented. The current disconnect operation deactivates the shared Instagram-account record, so it is also not suitable for independent customer sessions sharing the same Instagram account.

## Customer ownership architecture

The first distribution recommendation is a separate installation, database, and set of secrets for each buyer. The current database is not a multi-customer SaaS and has no durable DM Pilot user/workspace ownership model. See [the customer ownership decision and implementation plan](docs/architecture/customer-ownership.md) before changing authentication, account ownership, or deployment architecture.

## Hosting health checks
- `GET /health/live` returns HTTP 200 while the Node.js process is running.
- `GET /health/ready` returns HTTP 200 only when PostgreSQL accepts a lightweight query; otherwise it returns HTTP 503 without exposing connection details.
- Run `npm run db:migrate` as a release step before starting the web process and the separate worker.

## Tests
Run `npm test`. GitHub Actions also runs the Node test suite for pull requests to `main`.

Official Meta documentation:
https://developers.facebook.com/docs/instagram-platform/
