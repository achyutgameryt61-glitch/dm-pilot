# DM Pilot account isolation

## Current deployment model

DM Pilot is currently a **single-owner installation**, not a shared multi-customer SaaS. The owner login is configured with one `APP_OWNER_PASSWORD_HASH`, and the PostgreSQL database stores every Instagram account connected to that installation. The native account picker intentionally lists all active accounts in that installation.

This means the current backend must not be used as a shared service for unrelated customers. Sharing the same owner password and database would allow those users to see and select accounts belonging to the same installation.

## Required release model for the first customer sales

Until full multi-tenant authentication and authorization are implemented and independently tested, every customer must receive an isolated deployment:

- Separate web/backend service.
- Separate PostgreSQL database.
- Separate `APP_OWNER_PASSWORD_HASH` and `SESSION_SECRET`.
- Separate `TOKEN_ENCRYPTION_KEY`.
- Separate Meta app credentials/configuration where required by the customer's integration.
- Separate AI provider key and usage limits.
- No customer is given credentials for another customer's deployment.
- The original DM Pilot deployment and database remain private to the developer.

Do not point two customers at the same database or share the owner password. A separate APK alone does **not** provide account isolation; the server and database must also be isolated.

## Future shared-SaaS architecture (not yet implemented)

If DM Pilot later becomes one shared hosted service, implement tenant isolation before onboarding any customer:

1. Add a first-class tenant/workspace record and individual user identities; remove the shared owner password as customer authentication.
2. Add a non-null `tenant_id` foreign key to Instagram accounts and all customer-owned records. Migrate the current installation into one private tenant without changing its existing account IDs or tokens.
3. Scope every account lookup, list, update, disconnect, settings, inbox, analytics, and automation route by the authenticated tenant. Never trust a tenant ID supplied by the client.
4. Bind OAuth state to the authenticated user and tenant. On callback, save the Instagram account only to that tenant. Reject attempts to claim an Instagram account already owned by a different tenant unless an explicit, audited transfer flow is used.
5. Keep webhook routing by the globally unique Instagram account ID, then enqueue against that account's tenant-owned row. The worker must process by account ID and must never accept tenant ownership from an untrusted webhook payload.
6. Add database constraints and indexes for tenant-scoped uniqueness and lookups. Consider PostgreSQL row-level security as defense in depth, not as a replacement for scoped application queries.
7. Test cross-tenant denial for every read and write path, including inbox pagination, test replies, automation enable/disable, account switching, disconnect, OAuth reconnect, and webhook processing.
8. Add audit events for account connect/disconnect and tenant membership changes. Never log access tokens, session cookies, or private DM content.

## Acceptance criteria

- User A cannot list, select, inspect, disconnect, or send through User B's Instagram account.
- User A cannot read User B's inbox, analytics, reply instructions, or automation state, even if User A guesses an Instagram account ID or inbox message ID.
- OAuth callback cannot attach an account to a different tenant by changing request parameters.
- Webhook events are resolved only through the trusted stored Instagram account mapping.
- Worker processing remains account-scoped and does not mix instructions or credentials.
- Migration preserves the existing developer account and data.
- Automated integration tests prove both allowed same-tenant access and denied cross-tenant access.

## Release gate

Until either per-customer isolated deployments are provisioned or the shared-SaaS controls above are implemented and tested, DM Pilot must not be advertised or operated as a multi-customer shared service. Live automation remains disabled during this architecture work.
