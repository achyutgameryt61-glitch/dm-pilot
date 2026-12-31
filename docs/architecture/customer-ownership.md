# DM Pilot customer ownership and deployment decision

Status: proposed implementation plan; no database or runtime behavior is changed by this document.

## Product direction

The first sellable version should be delivered as a **separate installation for each buyer**, with that buyer controlling the source code, hosting project, PostgreSQL database, and private environment variables. This matches a source-code handoff better than operating one shared hosted service for unrelated customers.

A separate installation is an operational isolation boundary, not a substitute for authentication. Before a buyer's instance is exposed to the public internet or used with real customer data, it still needs an app-owner sign-in and protected account-management routes.

Do not describe the current shared deployment as a multi-customer SaaS. Its database has one global row per Instagram account ID and it has no durable DM Pilot user identity or ownership relation.

## Deployment models

### A. Separate installation per buyer — recommended first

- Each buyer receives their own repository/source-code copy, hosting service, database, domain, and secrets.
- Each installation serves one buyer/business workspace; it can connect the Instagram professional accounts that workspace controls.
- Add a small app-owner authentication layer before public use. The owner identity belongs to DM Pilot, not to Meta's OAuth identity.
- Keep all connected Instagram accounts, settings, inbox records, and worker activity inside that installation's database.
- A buyer must replace all secrets, encryption keys, database credentials, and Meta app configuration during handoff. Never transfer the developer's live production secrets.
- Do not share one database between buyers.

This avoids building a complex multi-tenant billing and membership system before it is needed.

### B. One centrally hosted service for many buyers — later only

A shared SaaS requires a real tenant boundary. Before enabling it, implement:

1. `app_users` with a stable internal user ID and secure authentication.
2. `workspaces` owned by users, plus `workspace_members` if team access is supported.
3. A non-null `workspace_id` on every connected Instagram account.
4. Workspace-scoped account selection, settings, analytics, inbox, OAuth callbacks, disconnect, and worker queries.
5. Authorization tests proving one workspace cannot read, change, disconnect, or process another workspace's data.
6. A safe data migration that backfills existing rows into a deliberately selected initial workspace before making ownership mandatory.
7. Rate limits, account/session recovery, audit logging, privacy controls, backup/restore, and operational monitoring.

Do not add a nullable `owner_user_id` column and call that multi-tenancy. It would leave existing global account access paths and worker queries unscoped.

## Safe implementation sequence

1. Decide the first distribution model (separate buyer installation is the current recommendation).
2. Add app-owner authentication independently of Meta login. Meta login only grants access to Instagram assets; it must not silently become the DM Pilot user identity.
3. Protect dashboard APIs and session lifecycle; use secure password hashing or a trusted identity provider, session rotation, CSRF/origin protection, and recovery procedures.
4. Define whether each installation has one owner or supports multiple team members.
5. Only if a shared SaaS is explicitly chosen, implement workspace ownership and tenant-scoped SQL with migration/backfill and cross-tenant integration tests.
6. Revisit disconnect semantics: deactivation must be scoped to the installation/workspace's connection record, not accidentally affect another customer's connection.

## Current risks and constraints

- `instagram_accounts.instagram_user_id` is globally unique.
- `account_settings` is keyed by the global Instagram account row.
- Inbox and analytics are scoped by the selected account ID, but there is no durable workspace ownership check behind that selection.
- `/api/accounts/select` checks the browser session's Meta-discovered account list; this is not a durable app-user authorization model.
- `/api/disconnect` deactivates the shared Instagram account row. This is acceptable only within the current single-owner prototype assumption and must be redesigned before unrelated customers share a database.
- The worker processes global queued records and relies on account-level settings; a future tenant model must ensure every claimed job remains tied to the owning workspace.

## Release gate

Do not deploy this branch to the current production service, enable automatic sending, or advertise it as production-ready merely because CI passes. Real Meta permissions, webhook delivery, database migrations, worker behavior, AI provider behavior, send-window handling, privacy/legal requirements, and end-to-end tests still need validation. Automation remains disabled by default.
