# DM Pilot Android client

This directory is the start of the full Android client, separate from the existing web dashboard and its tiny WebView preview wrapper.

## Product target

Build a native Android application for Android 8.0+ using Kotlin and Jetpack Compose. The release APK must contain the app's own navigation and screens, not simply load the website as its UI. The existing Render service remains the backend and is accessed over HTTPS.

## Screens

1. Owner sign-in: authenticate against the existing owner session endpoint.
2. Home: connection state, inbox summary, automation state.
3. Inbox: cursor-paginated incoming messages, refresh/load older, manual test reply.
4. AI settings: load/save reply instructions and run the AI connection test.
5. Analytics: lifetime and 24-hour metrics.
6. Automation: display every readiness check; enable/disable only through existing guarded backend endpoints.
7. Instagram connection: launch Meta OAuth in the system browser/custom tab and return to the app safely.

## Existing backend contract

The current backend exposes:
- `GET /api/owner/status`, `POST /api/owner/login`, `POST /api/owner/logout`
- `GET /api/status`, `GET /api/inbox`, `GET /api/analytics`
- `GET /api/instructions`, `POST /api/instructions`, `POST /api/ai/test`
- `POST /api/inbox/:id/test-reply`
- `GET /api/automation/status`, `POST /api/automation/enable`, `POST /api/automation/disable`
- `GET /auth/meta` for the Meta OAuth hand-off

## Security requirements

- Never embed Meta, AI, database, session-signing, or token-encryption secrets in the APK.
- Use HTTPS only and Android Network Security Config to disallow cleartext traffic.
- Keep owner authentication separate from Meta Instagram authentication.
- Use an OS-protected cookie/session store; do not log passwords, cookies, access tokens, or message contents.
- Preserve server-side same-origin/CSRF protections. Do not weaken the backend to accommodate a native client; design a dedicated native API authentication/CSRF contract first.
- Automation remains disabled unless the server's readiness endpoint explicitly allows it and the owner deliberately enables it.
- Do not expose the current single-owner backend as a multi-customer service. Each buyer receives a separate backend/database/secrets installation.

## Build and release gates

- Debug APK for internal installation tests only.
- Release APK signed with a dedicated production signing key, kept outside source control and backed up securely.
- Verify owner login/logout, session expiry, OAuth return, inbox pagination, instruction save, AI test, analytics, readiness checks, and guarded automation controls.
- Run Android lint and automated tests; verify on a physical Android device.
- Do not distribute until the native screens and backend integration are complete.