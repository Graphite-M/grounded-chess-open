import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Apply Google Services plugin ONLY when app/google-services.json is present
// so the public repository builds cleanly out-of-the-box without secrets.
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

val localProps = Properties().apply {
    val localFile = rootProject.file("local.properties")
    if (localFile.exists()) {
        localFile.inputStream().use { load(it) }
    }
}

fun readConfigProp(name: String): String {
    val fromGradle = (project.findProperty(name) as? String)?.trim()
    if (!fromGradle.isNullOrEmpty()) return fromGradle
    val fromLocal = localProps.getProperty(name)?.trim()
    if (!fromLocal.isNullOrEmpty()) return fromLocal
    return System.getenv(name)?.trim().orEmpty()
}

fun quoteForBuildConfig(value: String): String {
    val escaped = value.replace("\\", "\\\\").replace("\"", "\\\"")
    return "\"$escaped\""
}

android {
    namespace = "dev.groundedchess.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.groundedchess.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"

        buildConfigField("String", "FIREBASE_API_KEY", quoteForBuildConfig(readConfigProp("FIREBASE_API_KEY")))
        buildConfigField("String", "FIREBASE_APP_ID", quoteForBuildConfig(readConfigProp("FIREBASE_APP_ID")))
        buildConfigField("String", "FIREBASE_PROJECT_ID", quoteForBuildConfig(readConfigProp("FIREBASE_PROJECT_ID")))
        buildConfigField("String", "FIREBASE_STORAGE_BUCKET", quoteForBuildConfig(readConfigProp("FIREBASE_STORAGE_BUCKET")))
        buildConfigField("String", "FIREBASE_GCM_SENDER_ID", quoteForBuildConfig(readConfigProp("FIREBASE_GCM_SENDER_ID")))
    }

    buildTypes {
        debug {
            // Optional App Check debug token for debug builds only, from an untracked
            // place (local.properties, -P or the environment), never from the repository.
            // firebase-appcheck-debug reads R.string.firebase_app_check_debug_token and
            // ignores it in a non-debuggable build. Without it the debug provider makes
            // its own token and prints it to logcat for registration.
            val appCheckDebugToken = readConfigProp("APP_CHECK_DEBUG_TOKEN")
            if (appCheckDebugToken.isNotEmpty()) {
                resValue("string", "firebase_app_check_debug_token", appCheckDebugToken)
            }
        }
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
        // For the optional App Check debug token resource in debug builds (see buildTypes).
        resValues = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation(platform("com.google.firebase:firebase-bom:35.2.0"))
    implementation("com.google.firebase:firebase-ai")
    implementation("com.google.firebase:firebase-ai-ondevice:16.0.0-beta08")
    implementation("com.google.firebase:firebase-appcheck")
    implementation("com.google.firebase:firebase-appcheck-playintegrity")
    implementation("com.google.firebase:firebase-appcheck-debug")
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")
    implementation("com.google.firebase:firebase-config")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")

    implementation(platform("androidx.compose:compose-bom:2026.06.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")

    debugImplementation("androidx.compose.ui:ui-tooling")
}
