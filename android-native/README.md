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

Open this directory as an Android Gradle project, or use the native Android GitHub Actions workflow. A CI-safe placeholder API origin is used unless you explicitly set `-PDM_PILOT_API_BASE_URL=https://your-verified-staging-host`. A build that omits this property is not runnable against a real backend.

**Important deployment boundary:** do not use the existing single-owner production service for customer-tenant builds. The tenant backend remains unmerged and must first be reviewed and deployed to a separate verified staging service. Build runnable tester APKs only with that exact staging HTTPS origin. The default placeholder intentionally cannot reach a real service, preventing an accidentally shared CI artifact from connecting to the wrong backend. Do not point a customer release at production until the matching tenant backend is approved, deployed, and end-to-end tested.

## Instagram Login setup (no Facebook Page)

DM Pilot uses **Instagram API with Instagram Login** (Business Login for Instagram), not Facebook Login for Business / the older Unified Login flow. A Facebook Page is not required for this API family. The connected account must be an Instagram professional account (Business or Creator), and the Meta app must have the Instagram product configured.

Before the first real connection test:

1. In the Meta App Dashboard, add the Instagram product and configure Business Login for Instagram. Copy the Instagram App ID and App Secret into the server environment only; never place them in the Android client.
2. Register the exact HTTPS redirect URI `https://YOUR_STAGING_HOST/auth/meta/callback` in the Instagram Business Login settings and set `INSTAGRAM_REDIRECT_URI` to the same value.
3. Request `instagram_business_basic` and `instagram_business_manage_messages`. Use app-role/tester accounts until the app has the required production access.
4. Configure the Instagram Webhooks product with the HTTPS `/webhook` callback and the same private `META_VERIFY_TOKEN`. Subscribe the app to the `messages` field in the App Dashboard. DM Pilot separately attempts the Instagram account's `subscribed_apps` subscription after OAuth; verify both the app-level field and account-level subscription before assuming delivery works.
5. Confirm Business Verification, Advanced Access and App Review requirements for the customer scope you plan to support. Meta may restrict real-user webhook delivery and messaging until these are approved.

The native app deliberately hands OAuth to the web dashboard. It never stores the Instagram User token; the server encrypts it, checks its expiry, refreshes long-lived tokens before expiry, and keeps the token on the server.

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
