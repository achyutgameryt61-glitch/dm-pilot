# DM Pilot account isolation

## Product decision

DM Pilot is intended to become **one shared app/service with separate customer logins**. Each customer has a private workspace, similar to the separation users expect from Google accounts. This replaces the earlier proposal to rely on separate customer deployments as the primary product model.

A customer must authenticate before any customer data is loaded. The backend—not merely the UI—must enforce workspace ownership on every request.

## Current state and release blocker

The current backend is a **single-owner installation**, not a shared multi-customer SaaS. It uses one `APP_OWNER_PASSWORD_HASH` owner identity, stores Instagram accounts globally in one database, and the account discovery endpoint lists all active Instagram accounts in that database.

Therefore the current deployment must not be opened to unrelated customers. Do not onboard multiple customers, share the owner password, or enable live automation for a shared customer service until the controls below are implemented and tested.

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
6. Add CSRF/origin protections to every state-changing browser endpoint.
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

- Customer users, workspaces, memberships, email-verification tokens, password-reset tokens, login-lockout fields, and session-version fields.
- Database migrations assign pre-existing Instagram data to a private legacy workspace.
- Customer password hashing and verification use Node.js scrypt with fixed, bounded parameters.
- Verification and password-reset tokens are stored as SHA-256 hashes, expire, and are one-time use. Verification resend invalidates the previous link; failed email delivery cleanup is fenced to the exact token that failed.
- Password reset requests and completions serialize on the customer row, leaving at most one valid reset link. Password reset increments the user's session version; authenticated requests compare the session version with the current database value.
- Customer registration, verification, resend, login, logout, and reset endpoints exist. Password reset and resend responses are generic for known and unknown emails. Email delivery uses a server-side Resend HTTPS API key; it is never sent to clients.
- Customer auth throttles use database-backed per-IP and per-email buckets; expired rate-limit keys are periodically pruned without clearing active lockouts.
- Account discovery, account selection, settings, inbox, analytics, and test-reply reservation have tenant-scoped storage functions.
- Instagram account IDs remain globally unique and a connection update is rejected if the account belongs to another tenant.
- Existing owner data can be claimed by a customer login only after the original owner authenticates with the legacy owner password.
- The web dashboard and native Android app have customer login/registration entry points.

This is **not yet a release-ready multi-tenant system**. The current draft has passing backend regression CI and Android CI, including native cookie-isolation unit tests, but CI is not a substitute for a full security review or real-world validation. Remaining release gates include completing the route-by-route and worker/webhook review, rehearsing migrations against a safe production-like database backup, verifying the real email sender/domain and customer email flows, configuring stable Android release signing, and completing end-to-end device tests. Meta App Review/Business Verification and permission approval are also separate requirements for broader customer onboarding. The shared service must remain unavailable to outside customers until these gates pass.
