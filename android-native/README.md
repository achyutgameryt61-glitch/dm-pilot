# DM Pilot native Android client

Real Kotlin + Jetpack Compose Android application; not a WebView wrapper.

- Minimum Android 8.0 (API 26).
- HTTPS-only API transport; no Instagram or AI secrets are embedded in the APK.
- Customer sign-in and registration use a separate DM Pilot email/password identity. Registration requires email verification; password recovery uses a one-time email link.
- The legacy installation-owner login remains available only for the private migration/claim flow; it is not the normal customer login.
- Sessions use an in-memory cookie jar scoped to the configured API host. Logout clears the local cookie even if the network request fails. Sessions are not persisted between app launches in this first iteration.
- Instagram OAuth is completed through the secure web dashboard. The native app only discovers, selects, and switches between Instagram accounts belonging to the authenticated customer workspace; it never receives or stores Meta access tokens.
- A fresh session automatically selects the customer's only connected Instagram account; when multiple accounts exist, the customer must choose one. If none are connected, the app offers a secure browser handoff to the web dashboard.
- The inbox loads recent messages and supports cursor-based loading of older messages without exposing cross-account data.
- Automation can be enabled only after server-side readiness checks pass and a confirmation dialog is accepted; pausing is also available. The app never enables automation automatically.

## Build

Open this directory as an Android Gradle project, or use the native Android GitHub Actions workflow. The API origin defaults to the current DM Pilot service and can be changed with `-PDM_PILOT_API_BASE_URL=https://your-service.example`.

**Important deployment boundary:** the default API origin is the currently deployed single-owner Render service. It does not yet run the unmerged customer-tenant backend, so customer registration/login in this native build must not be treated as live-ready against that URL. After the tenant backend has been reviewed and deliberately deployed to a separate verified staging service, build against that exact HTTPS origin with `-PDM_PILOT_API_BASE_URL=https://your-verified-staging-host`. Do not point a customer release at the existing production URL until the matching tenant backend is deployed and end-to-end tested.

## Before release

- Verify the customer email sender/domain and test real registration, verification, password recovery, and logout flows.
- Persist sessions only using Android Keystore-backed encryption, with expiry and server-side revocation behavior; otherwise retain the current re-login-on-launch behavior.
- Add complete account-connection guidance and recoverable empty/error states.
- Verify inbox pagination and all API response mappings against the deployed backend.
- Device-test customer login, workspace/account isolation, account switching, inbox, analytics, settings, process death, and network failure.
- Verify native automation enable/pause against the same end-to-end safety gates and manual test protocol before release.
- Configure stable production signing with a keystore owned and backed up by the app owner. Never commit the keystore or passwords. GitHub Actions accepts these repository secrets: `DM_PILOT_RELEASE_KEYSTORE_BASE64`, `DM_PILOT_RELEASE_STORE_PASSWORD`, `DM_PILOT_RELEASE_KEY_ALIAS`, and `DM_PILOT_RELEASE_KEY_PASSWORD`. The Gradle build rejects partial signing configuration; without all values, the Release variant is only an unsigned compile check.
- Keep a secure offline backup of the keystore. Losing it can prevent future updates from installing over the signed app.
- Unsigned or debug-signed CI artifacts are test-only.
