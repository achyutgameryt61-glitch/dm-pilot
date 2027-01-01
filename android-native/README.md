# DM Pilot native Android client

Real Kotlin + Jetpack Compose Android application; not a WebView wrapper.

- Minimum Android 8.0 (API 26).
- HTTPS-only API transport; no Instagram or AI secrets are embedded in the APK.
- Owner authentication uses the existing server-side password login and an in-memory session cookie; sign-out revokes the server session and clears the local cookie.
- Instagram OAuth is completed through the existing secure web dashboard. The native owner session can then discover, select, and switch between active accounts from the single-installation database; it never receives or stores the Meta access token.
- Automation can be enabled only after server-side readiness checks pass and a confirmation dialog is accepted; pausing is also available. The app never enables automation automatically.
- Session cookie is not persisted between app launches in this first iteration.

## Build
Open this directory as an Android Gradle project, or use the native Android GitHub Actions workflow. The API origin defaults to the current DM Pilot service and can be changed with `-PDM_PILOT_API_BASE_URL=https://your-service.example`.

## Before release
- Persist the owner session only using Android Keystore-backed encryption, with expiry and logout/revocation behavior.
- Add complete account-connection guidance and recoverable empty/error states.
- Verify inbox pagination and all API response mappings against the deployed backend.
- Device-test login, account selection, inbox, analytics, settings, process death and network failure.
- Verify native automation enable/pause against the same end-to-end safety gates and manual test protocol before release.
- Add production signing and secure key backup; debug APKs are test-only.
