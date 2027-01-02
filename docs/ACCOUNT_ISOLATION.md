# DM Pilot account isolation

## Product decision

DM Pilot is intended to become **one shared app/service with separate customer logins**. Each customer has a private workspace, similar to the separation users expect from Google accounts. This replaces the earlier proposal to rely on separate customer deployments as the primary product model.

A customer must authenticate before any customer data is loaded. The backend—not merely the UI—must enforce workspace ownership on every request.

## Current state and release blocker

The **deployed Render service and production base branch** remain a single-owner installation, not a shared multi-customer SaaS. Production has not been updated with the customer-tenant draft and must not be treated as a multi-customer service.

Draft PR #6 (`security/tenant-account-isolation`) contains the first customer-identity and tenant-isolation implementation, but it is still unmerged and undeployed. Its code and CI results do not change the live service. Do not onboard unrelated customers to production, share the legacy owner password, or enable live automation for a shared service.

## Required customer experience

- Each customer registers or receives an individually provisioned account and signs in with their own credentials.
- Each customer has a private workspace/tenant.
- After login, the customer sees only Instagram accounts they connected to their own workspace.
- A new or logged-out customer sees no other customer's account suggestions, usernames, DMs, analytics, instructions, or automation state.
- Logout clears the authenticated session and local customer-specific UI state.
- Switching users cannot reuse the previous user's selected Instagram account, cached inbox, or settings.
- Password reset and account recovery must not reveal whether another customer's email/account exists.
- Customer account credentials are never displayed to other customers. Instagram access tokens and provider secrets remain server-side and encrypted.

## Authentication requirements

1. Replace the single shared owner password with individual customer user records and secure password authentication.
2. Store password hashes using a modern password-hashing scheme (Argon2id preferred; scrypt with reviewed parameters is an acceptable existing-stack fallback). Never store plaintext passwords.
3. Use opaque, random server-side sessions with secure, HttpOnly, SameSite cookies; rotate the session identifier after login and privilege changes.
4. Apply per-account and per-IP login throttling, generic login/recovery errors, and safe password-reset tokens with short expiry and one-time use.
5. Require verified email before account recovery or sensitive account changes. Do not expose email addresses or account-existence information in public endpoints.
6. Require a session-bound synchronizer CSRF token on every state-changing browser/API request, with same-origin validation; only Meta webhook POSTs may use the separate HMAC-signature protection path.
7. Keep admin/support access separate, least-privileged, and audited. No support view may silently expose private DMs or credentials.

## Tenant and data model

1. Add a first-class tenant/workspace table and individual user identities.
2. Add tenant membership with role and status. Every normal customer must resolve to one authorized tenant context from the authenticated session.
3. Add a non-null `tenant_id` foreign key to Instagram accounts and every customer-owned record, including account settings, inbox messages, analytics/derived records, automation state, and related audit metadata.
4. Add database constraints and indexes for tenant-scoped ownership and lookups. Use composite foreign keys where appropriate so child rows cannot reference an account from another tenant.
5. Migrate the existing developer account and its records into one private tenant. Preserve existing account IDs, tokens, inbox history, settings, and automation-off state.
6. Never accept a tenant ID from a client as proof of authorization. Derive tenant scope from the authenticated server-side session and verify membership on every request.
7. Consider PostgreSQL row-level security as defense in depth, not as a replacement for scoped application queries.

## API isolation requirements

Every account list, account selection, OAuth connection, status, disconnect, inbox, inbox pagination, analytics, instructions, AI test, test reply, automation readiness, enable, disable, and account settings operation must be scoped to the authenticated tenant.

- `/api/accounts/available` must return only accounts belonging to the authenticated tenant.
- Account selection must verify tenant ownership in the same database operation that loads the account.
- Inbox message IDs and cursors must not allow cross-tenant reads or writes.
- Automation and send paths must resolve the account through the tenant-scoped authenticated context; never trust an account ID alone.
- Use non-disclosing 404/403 behavior for guessed identifiers and avoid response differences that reveal another tenant's records.
- Clear all customer-specific session state on logout and account switching.
- Apply `Cache-Control: no-store` to private API responses and prevent shared caches from storing customer data.

## OAuth and webhook isolation

1. Bind OAuth state to the authenticated user, tenant, and session. Use one-time state with expiry.
2. On OAuth callback, attach the Instagram account only to the tenant authorized by the original server-side OAuth state—not a tenant ID supplied in the callback.
3. Prevent the same Instagram account from being claimed by two tenants unless a deliberate, audited ownership-transfer process is implemented.
4. Keep webhook routing by the globally unique Instagram account ID, then resolve its trusted stored tenant/account row and enqueue the event against that row.
5. Never accept tenant ownership from an untrusted webhook payload.
6. Workers must load the tenant-owned account, token, reply instructions, and automation settings as one consistent scoped unit. They must never mix a token or instructions from a different tenant.
7. Keep Meta tokens encrypted at rest; never return tokens to web or Android clients and never log tokens, cookies, passwords, or private DM content.

## Android app requirements

- Login and logout use the same individual customer identity as the web app.
- The app must not receive a global list of Instagram accounts.
- Account discovery is always tenant-scoped by the authenticated server session.
- On logout, clear the in-memory cookie jar and every customer-specific screen/cache/state.
- On login as another customer, fetch fresh status and account data; do not display stale information from the prior session.
- Serialize refreshes so a slower request cannot overwrite a newer account selection or private view.
- Automatically select the only active customer-owned Instagram account; require an explicit choice when multiple accounts exist.
- Use cursor-based inbox pagination and a secure browser handoff for Instagram OAuth; never embed customer secrets or Meta access tokens in the APK.

## Mandatory isolation tests

Create at least two test tenants (A and B), two users, and separate Instagram accounts/messages/settings. Prove all of the following:

- A can list/select/read/update/disconnect only A's Instagram accounts.
- B can list/select/read/update/disconnect only B's Instagram accounts.
- A cannot read B's inbox, analytics, instructions, automation state, or account details by guessing IDs.
- A cannot use B's inbox message ID for a test reply or trigger B's automation.
- Cursors and pagination cannot cross tenant boundaries.
- OAuth state cannot attach an account to another tenant by changing request parameters or replaying state.
- Webhooks resolve to the correct stored account and tenant.
- Worker jobs use only the correct tenant's token, instructions, and automation state.
- Logout and switching from A to B clears all A-specific UI/session data.
- Unauthenticated requests cannot enumerate customers, usernames, or account suggestions.
- Concurrent requests, session expiry, reconnect, disconnect, and migration preserve isolation.

## Release gate

Do not market or operate DM Pilot as a shared multi-customer service until individual authentication, tenant-scoped storage and authorization, OAuth/webhook/worker isolation, and cross-tenant integration tests are implemented and passing. Keep live automation disabled during this architecture work. A green UI or successful login alone is not evidence of tenant isolation.

## Implementation status — draft branch

The current draft pull request contains the first implementation layer:

- Customer users, workspaces, memberships, email-verification tokens, password-reset tokens, login-lockout fields, and session-version fields, with migrations assigning pre-existing Instagram data to a private legacy workspace.
- Customer passwords use fixed, bounded Node.js scrypt parameters. Verification and password-reset tokens are stored as SHA-256 hashes, expire, and are one-time use.
- Verification resend invalidates the prior link and cancels its queued email; successful verification and password-reset completion also cancel obsolete queued links. Verification, resend, and password-reset transactions use a consistent customer-first lock order.
- Password-reset requests and completions serialize on the customer row so only one reset link is valid at a time. Password reset increments the user's session version and revokes existing sessions.
- Registration, verification, resend, login, logout, reset, and legacy-claim endpoints exist. Registration, resend, and reset persist a keyed, encrypted request command before returning their generic response; the request path does not query customer existence. A separate worker performs account lookup and creates the account/token/outbox rows. This keeps the public response generic while ensuring an accepted request survives a web-process restart.
- Customer auth throttles use database-backed per-IP and per-email buckets. Shared PostgreSQL budgets protect all `/api` and `/auth` requests and apply a separate six-per-minute per-IP/workspace/Instagram-account limit to AI test and manual test-reply actions. The rate-limiter store expires stale counters; the application auth limiter also prunes old HMAC-keyed records without clearing active lockouts.
- Registration/legacy-claim/resend/reset commands are stored in `customer_email_requests` with AES-256-GCM-encrypted payloads (including passwords while registration is pending), a keyed email fingerprint, expiring leases, bounded retries, and terminal payload scrubbing. Verification-resend and password-reset outbox jobs carry a unique source request ID, so a crash after token/outbox commit cannot generate a second link on retry. The worker safely retries after a crash following account creation. Verification/reset messages are then inserted into `customer_email_outbox` in the same transaction as their one-time tokens; recipient/link payloads are encrypted at rest, stale links are cancelled, terminal payloads are scrubbed, and Resend idempotency keys are stable and environment-scoped.
- Legacy-owner access and legacy claims require an active legacy workspace. The original owner password remains a migration/claim path, not the normal customer login.
- Account discovery, account selection, settings, inbox, analytics, test-reply reservation, and automation operations use tenant-scoped storage functions.
- Every unsafe browser/API request passes the global session-bound synchronizer CSRF middleware; the web dashboard and Android client obtain the session token and send `X-CSRF-Token`. Missing or invalid values fail with 403. Meta webhook POSTs are the only exception and require the provider's HMAC signature. Instagram account IDs remain globally unique and cannot be reassigned across tenants by a normal connection update.
- Worker lookups join inbox, Instagram account, and settings using matching tenant IDs. Send reservation rechecks that the account is active, tenant IDs match, and automation is still enabled. Ambiguous Meta send outcomes are not automatically retried, reducing duplicate-reply risk.
- Migration 020 marks existing Unified Login credentials as legacy/inactive, clears old encrypted tokens/Page credentials, disables automation, and preserves account/workspace identity, inbox history and reply instructions. Existing accounts reconnect through Instagram Login before worker sends resume.
- The web dashboard has accessible show/hide password controls, clears hidden passwords on mode changes, and supports verification resend. The native app has customer login/registration/reset/resend, host-scoped in-memory cookies, single-account auto-selection only when unambiguous, cursor-based inbox pagination, and a secure browser handoff for OAuth.

This remains **a draft, not a release-ready multi-tenant service**. On verified application revision `42f693a7ecb091be77e4abf9ab0382e6ce7d8e67`, both backend CI workflows passed 149 tests each (149 passed, zero failed, zero skipped), all 19 migrations applied successfully to clean CI PostgreSQL databases, `npm audit --omit=dev --audit-level=high` reported zero vulnerabilities, Gitleaks v3 reported no leaks, and both push and pull-request CodeQL scans reported zero findings. The previous session-middleware CSRF finding was fixed with a session-bound synchronizer token checked on all state-changing browser/Android requests; Meta webhook POSTs use HMAC-SHA256 separately. Instagram Login uses the Instagram profile `/me` user ID as the canonical professional-account identifier. Long-lived token refresh uses UUID-fenced leases; stale workers cannot overwrite a newer token or release its lease. Android CI on this revision passed unit tests, lint, Debug build and Release compilation. The Release build is unsigned and the Debug artifact is test-only because no owner-controlled signing keystore is configured. CI is not a substitute for real-world validation or an independent security assessment.

Remaining release gates include a separate tenant-enabled staging service and staging database; rehearsing migrations against a safe backup/restore process before any existing database is touched; verifying the real Resend sender domain and end-to-end verification/reset delivery, including worker restart/retry behavior; supplying an app-owner-controlled stable Android signing keystore through protected secrets; and completing signed release/device tests. Meta App Review, Business Verification, and permission approval are separate requirements for broader customer onboarding. See [the staging and release runbook](STAGING_RELEASE_RUNBOOK.md) for the ordered handoff. No changes from this draft are deployed to production; keep the shared service closed to outside customers and live automation disabled until all gates are satisfied.
