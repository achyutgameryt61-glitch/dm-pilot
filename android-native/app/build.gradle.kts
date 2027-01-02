import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
// Fail closed in CI and local builds: a runnable tester APK must name its verified staging API explicitly.
val apiBaseUrl = providers.gradleProperty("DM_PILOT_API_BASE_URL").orElse("https://configure-staging-api.invalid").get()
val parsedApiBaseUrl = URI(apiBaseUrl)
require(
    parsedApiBaseUrl.scheme == "https" &&
        !parsedApiBaseUrl.host.isNullOrBlank() &&
        parsedApiBaseUrl.rawUserInfo == null &&
        parsedApiBaseUrl.rawPath.isNullOrEmpty() &&
        parsedApiBaseUrl.rawQuery == null &&
        parsedApiBaseUrl.rawFragment == null
) { "DM_PILOT_API_BASE_URL must be an HTTPS origin only, without credentials, path, query, or fragment." }
require(!parsedApiBaseUrl.host.orEmpty().removeSuffix(".").equals("dm-pilot-wlb4.onrender.com", ignoreCase = true)) {
    "Tenant tester builds must not target the existing single-owner production service."
}

// Release signing is optional for CI compile checks, but all four values must
// be supplied together before a signed Release APK can be produced.
val releaseStoreFile = providers.environmentVariable("DM_PILOT_RELEASE_STORE_FILE").orNull
val releaseStorePassword = providers.environmentVariable("DM_PILOT_RELEASE_STORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("DM_PILOT_RELEASE_KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable("DM_PILOT_RELEASE_KEY_PASSWORD").orNull
val releaseSigningValues = listOf(
    releaseStoreFile, releaseStorePassword, releaseKeyAlias, releaseKeyPassword
)
val releaseSigningConfigured = releaseSigningValues.any { !it.isNullOrBlank() }
val releaseSigningComplete = releaseSigningValues.all { !it.isNullOrBlank() }
check(!releaseSigningConfigured || releaseSigningComplete) {
    "Release signing requires DM_PILOT_RELEASE_STORE_FILE, DM_PILOT_RELEASE_STORE_PASSWORD, DM_PILOT_RELEASE_KEY_ALIAS, and DM_PILOT_RELEASE_KEY_PASSWORD."
}
android {
    namespace = "com.dmpilot.app"
    buildFeatures { buildConfig = true }
    compileSdk = 35
    defaultConfig {
        applicationId = "com.dmpilot.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        buildConfigField("String", "API_BASE_URL", "\"$apiBaseUrl\"")
    }
    signingConfigs {
        if (releaseSigningComplete) {
            create("release") {
                storeFile = file(releaseStoreFile!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }
    buildTypes {
        getByName("release") {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (releaseSigningComplete) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
    debugImplementation("androidx.compose.ui:ui-tooling")
}
