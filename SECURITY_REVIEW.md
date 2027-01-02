# DM Pilot Security Review

**Engineering review updated:** 2027-01-02  
**Scope:** Source review of the single-owner core and the unmerged customer-tenant draft, including Node.js/Express authentication, Meta OAuth and webhooks, token storage, inbox access, AI-triggered endpoints, worker send path, and browser security policy. This is not an independent security assessment.

## Controls reviewed

- Production startup requires PostgreSQL, a 32-byte token-encryption key, a session secret, HTTPS app origin, and an exact Meta OAuth callback URL. A valid scrypt owner-password hash is required only while `LEGACY_OWNER_LOGIN` is enabled; customer sign-in uses individual customer credentials.
- Owner-only middleware protects application APIs and Meta OAuth routes. Login rotates the session ID; the OAuth callback rotates it again while preserving the authenticated owner identity.
- Session cookies use HttpOnly, SameSite=Lax, Secure in production, and a 12-hour lifetime.
- All state-changing browser and API requests are checked by a global session-bound synchronizer CSRF middleware. The dashboard and native Android client fetch the unpredictable 32-byte session token and send it in `X-CSRF-Token`; malformed, missing, or mismatched tokens are rejected with 403 using a constant-time comparison. The only unsafe-request exception is the Meta webhook POST, which independently requires a valid HMAC-SHA256 signature. Browser requests also enforce the configured same-origin policy.
- Instagram access tokens are encrypted at rest using AES-256-GCM. Database TLS certificate verification is enabled by default.
- Meta webhook POSTs require an HMAC-SHA256 signature over the raw request body. Webhook subscription verification compares the verification token in constant time.
- SQL queries use parameterized values; inbox reads and one-off test replies are scoped to the selected account.
- Message sending checks the Instagram reply window, automation state, active workspace/account, and final send reservation before contacting Meta. Known expired Instagram credentials are rejected on worker and manual send paths. Ambiguous sends are not blindly retried.
- Browser responses include anti-framing, MIME-sniffing, referrer, permissions, HSTS-in-production, and Content Security Policy headers.
- Dashboard scripts and styles are external files so the policy can disallow inline scripts and styles.
- Every `/api` and `/auth` request passes through a shared PostgreSQL-backed per-IP budget (240 requests per minute by default), including customer endpoints and Meta OAuth. Customer registration, login, email verification, resend, password-reset, and owner-login flows retain their narrower database-backed HMAC-keyed limits. AI test/reply operations also use a separate six-per-minute PostgreSQL-backed budget keyed by IP, workspace, and Instagram account; the limiter fails closed if its shared store is unavailable.
- Migration 020 invalidates legacy Unified Login credentials, clears their stored encrypted/Page credentials, deactivates those rows, and disables automation. Existing customers must reconnect through Instagram Login before sending; inbox history and account/workspace identity are preserved.
- Customer registration/claim/resend/reset commands are durably stored before generic acknowledgement in `customer_email_requests`; email and password inputs are AES-256-GCM encrypted, keyed email fingerprints avoid plaintext lookup keys, workers recover expired leases, and terminal command payloads are scrubbed. The worker then creates verification/reset outbox rows in the same transaction as auth tokens and drains `customer_email_outbox` with stale-link cancellation, bounded retry/backoff, terminal payload scrubbing, a unique request-ID fence against duplicate resend/reset links after worker crashes, and stable environment-scoped Resend idempotency keys.
- CI includes production dependency auditing, CodeQL JavaScript analysis, and full-history Gitleaks scanning.

## Automated checks observed

- On verified application revision `42f693a7ecb091be77e4abf9ab0382e6ce7d8e67`, both backend workflows passed **149 tests each: 149 passed, zero failed, zero skipped**. All 20 migrations applied successfully to clean CI PostgreSQL databases, including the UUID-fenced Instagram token-refresh lease migrations.
- The production dependency audit reported **zero vulnerabilities**; both backend workflows use the committed npm lockfile through `npm ci`.
- Android unit tests, lint, Debug build, and Release compilation all passed. The Release output is an unsigned compile check because no app-owner signing keystore is configured; the Debug APK artifact is test-only.
- Gitleaks v3 full-history push and pull-request scans completed successfully and reported **no leaks**.
- Both push and pull-request CodeQL analyses completed successfully with **zero findings**. The previous `js/missing-token-validation` CSRF finding was addressed by global session-bound synchronizer tokens; no suppression is used.

These are point-in-time CI results. Re-run all checks against the exact final release commit before distribution. A zero-finding CodeQL scan is not a substitute for independent security assessment. See [the staging and release runbook](docs/STAGING_RELEASE_RUNBOOK.md) for deployment sequencing and external release gates.

These are point-in-time CI results. Re-run all checks against the exact final release commit before distribution. A zero-finding CodeQL scan is not a substitute for an independent security assessment. See [the staging and release runbook](docs/STAGING_RELEASE_RUNBOOK.md) for deployment sequencing and external release gates.

## Remaining risks and release requirements

1. **No independent penetration test has been performed.** Do not market DM Pilot as penetration-tested or “airtight” until an independent assessment is completed.
2. **Traffic thresholds still need real-world tuning.** The shared per-IP API/OAuth budget is 240 requests per minute and the AI action budget is six per minute per IP/workspace/account. Validate these values against dashboard polling, NAT-shared users, normal bursts, and database load before public onboarding.
3. **Live email delivery is not yet verified.** Durable encrypted request intake and outbox workers are implemented in the draft, but the real Resend sender domain, provider idempotency behavior, email deliverability, queue recovery, and encryption-key rotation procedure must be tested with the actual deployment configuration before customer onboarding.
4. **Production and draft capabilities differ.** The deployed core remains a single-owner installation. The unmerged `security/tenant-account-isolation` draft adds separate customer logins and tenant-scoped workspaces, but it is not deployed, independently audited, or approved for public customer onboarding. Do not treat the live single-owner service as a shared multi-customer installation.
5. **Dependency reproducibility:** `package-lock.json` is now committed (lockfile version 3), and both backend CI workflows use `npm ci` before running the production dependency audit and test suite. Re-run the audit against the exact release commit before distribution.
6. **Production secrets were not inspected.** Before release, verify the actual Render values meet the requirements without sharing their values: SESSION_SECRET at least 32 random bytes; unique 32-byte TOKEN_ENCRYPTION_KEY; valid APP_OWNER_PASSWORD_HASH when `LEGACY_OWNER_LOGIN=true`; Meta and AI secrets kept server-side; PostgreSQL TLS verification enabled.
7. **Encryption-key rotation and disaster recovery need a documented operational procedure.** Losing `TOKEN_ENCRYPTION_KEY` makes stored Meta tokens, pending encrypted customer requests, and pending email outbox payloads unreadable. Drain both durable email queues before planned rotation; no online multi-key decryption rotation is implemented.
8. **Meta permissions, app review, and platform-policy compliance are separate from code security.** A secure implementation does not imply Meta approval or permission for public customer use.

## Release decision

**Not security-certified.** Keep live automation disabled until the latest source commit passes CI, production configuration is verified, migration rehearsal and end-to-end testing are complete, and the deployment is explicitly approved. The tenant draft remains separate from the live deployment. Treat this review as an engineering checklist, not a warranty or security certification.
