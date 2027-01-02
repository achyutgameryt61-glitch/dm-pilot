# Security Policy

DM Pilot handles private Instagram messages and access tokens. Security reports are welcome.

## Reporting a vulnerability

Please do not publish suspected vulnerabilities, access tokens, private messages, or exploit details in public issues.

Email **echoframe1121@gmail.com** with:
- A concise description of the affected feature or endpoint.
- The impact you believe is possible.
- Reproduction steps using only accounts and data you are authorized to test.
- Relevant logs with passwords, tokens, cookies, message contents, and personal data removed.

Do not access, modify, or retain another person's data. Do not perform denial-of-service testing or test against accounts you do not own or have explicit permission to use.

## Deployment security requirements

A production deployment must:
- Use HTTPS and an exact HTTPS `APP_ORIGIN`.
- Set a strong, unique `SESSION_SECRET` (at least 32 bytes).
- Set a valid scrypt `APP_OWNER_PASSWORD_HASH`.
- Set a unique 32-byte `TOKEN_ENCRYPTION_KEY` and keep it separate from source control.
- Use PostgreSQL with certificate verification enabled.
- Keep API keys, Meta app secrets, tokens, and encryption keys out of logs, client code, commits, and screenshots.
- Keep automation disabled until the Instagram connection, webhook delivery, worker, AI provider, and reply behavior have been verified.

## Scope

DM Pilot is currently designed as a single-owner installation. It is not yet a multi-tenant hosted service. Each buyer should deploy an isolated installation with their own credentials, database, and encryption key until tenant isolation is independently designed and tested.
