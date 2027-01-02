# DM Pilot Security Review

**Review date:** 2027-01-01  
**Scope:** Node.js/Express backend, owner authentication, Meta OAuth and webhooks, token storage, inbox access, AI-triggered endpoints, worker send path, and browser security policy.

## Controls reviewed

- Production startup requires PostgreSQL, a 32-byte token-encryption key, a valid scrypt owner-password hash, a session secret, HTTPS app origin, and an exact Meta OAuth callback URL.
- Owner-only middleware protects application APIs and Meta OAuth routes. Login rotates the session ID; the OAuth callback rotates it again while preserving the authenticated owner identity.
- Session cookies use HttpOnly, SameSite=Lax, Secure in production, and a 12-hour lifetime.
- Mutating browser endpoints enforce same-origin request checks.
- Instagram access tokens are encrypted at rest using AES-256-GCM. Database TLS certificate verification is enabled by default.
- Meta webhook POSTs require an HMAC-SHA256 signature over the raw request body. Webhook subscription verification compares the verification token in constant time.
- SQL queries use parameterized values; inbox reads and one-off test replies are scoped to the selected account.
- Message sending checks the Instagram reply window, automation state, and send reservation before contacting Meta. Ambiguous sends are not blindly retried.
- Browser responses include anti-framing, MIME-sniffing, referrer, permissions, HSTS-in-production, and Content Security Policy headers.
- Dashboard scripts and styles are external files so the policy can disallow inline scripts and styles.
- Expensive AI test/reply endpoints have per-process rate limits.
- CI includes production dependency auditing, CodeQL JavaScript analysis, and full-history Gitleaks scanning.

## Automated checks observed

- PostgreSQL migration and integration test workflow has passed on the reviewed development revision.
- Production dependency audit completed successfully on that revision.
- CodeQL JavaScript analysis completed successfully.
- Gitleaks full-history scan completed successfully and reported no failure.

These checks are point-in-time results. Re-run them against the exact release commit before distribution. A successful CodeQL workflow run means the analysis completed; it is not a guarantee that the application has no vulnerabilities.

## Remaining risks and release requirements

1. **No independent penetration test has been performed.** Do not market DM Pilot as penetration-tested or “airtight” until an independent assessment is completed.
2. **Rate limiting is in process memory.** It is suitable only for the current single-instance installation. A multi-instance hosted product needs a shared limiter (for example, PostgreSQL or Redis) and broader API abuse controls.
3. **Single-owner architecture only.** DM Pilot is not currently a multi-tenant SaaS. Each buyer should receive an isolated deployment, database, secrets, and encryption key. Do not combine customers in one shared installation.
4. **No committed dependency lockfile was present during this review.** CI audits the versions resolved at run time, but a release should commit and audit a reproducible lockfile.
5. **Production secrets were not inspected.** Before release, verify the actual Render values meet the requirements without sharing their values: SESSION_SECRET at least 32 random bytes; unique 32-byte TOKEN_ENCRYPTION_KEY; valid APP_OWNER_PASSWORD_HASH; Meta and AI secrets kept server-side; PostgreSQL TLS verification enabled.
6. **Encryption-key rotation and disaster recovery need a documented operational procedure.** Losing TOKEN_ENCRYPTION_KEY makes stored Meta tokens unreadable.
7. **Meta permissions, app review, and platform-policy compliance are separate from code security.** A secure implementation does not imply Meta approval or permission for public customer use.

## Release decision

**Not security-certified.** Keep live automation disabled until the latest CI run passes, production configuration is verified, and an end-to-end test is completed. Treat this review as an engineering checklist, not a warranty or security certification.
