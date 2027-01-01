# DM Pilot native Android client

Real Kotlin + Jetpack Compose Android application; not a WebView wrapper.

- Minimum Android 8.0 (API 26).
- HTTPS-only API transport; no Instagram or AI secrets are embedded in the APK.
- Owner authentication uses the existing server-side password login and an in-memory session cookie.
- Instagram connection is intentionally not faked. The native OAuth hand-off is a required next backend milestone.
- Automation is displayed as status only; live enablement remains unavailable in this initial native client.
- Session cookie is not persisted between app launches in this first iteration.

## Build
Open this directory as an Android Gradle project, or use the native Android GitHub Actions workflow.

## Required next backend milestone
The current Meta OAuth flow is bound to the browser's PostgreSQL session cookie. A native app cannot safely assume the browser and app share that cookie. Implement a one-time, expiring, single-use OAuth hand-off code bound to the authenticated owner session and exchange it over HTTPS. Never place Meta access tokens in deep links or clipboard text.
