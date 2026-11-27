package dev.groundedchess.app

import android.app.Application
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.appcheck.appCheck
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory
import com.google.firebase.firestore.firestore
import com.google.firebase.firestore.firestoreSettings
import com.google.firebase.firestore.persistentCacheSettings

class GroundedChessApplication : Application() {

    var firebaseConfigured: Boolean = false
        private set

    var firebaseConfigSource: String = "Demo / Offline"
        private set

    override fun onCreate() {
        super.onCreate()
        initializeFirebaseSafely()
    }

    private fun initializeFirebaseSafely() {
        val existingApps = FirebaseApp.getApps(this)
        if (existingApps.isNotEmpty()) {
            firebaseConfigured = true
            firebaseConfigSource = "google-services.json"
        } else if (
            BuildConfig.FIREBASE_API_KEY.isNotBlank() &&
            BuildConfig.FIREBASE_APP_ID.isNotBlank() &&
            BuildConfig.FIREBASE_PROJECT_ID.isNotBlank()
        ) {
            val builder = FirebaseOptions.Builder()
                .setApiKey(BuildConfig.FIREBASE_API_KEY)
                .setApplicationId(BuildConfig.FIREBASE_APP_ID)
                .setProjectId(BuildConfig.FIREBASE_PROJECT_ID)
            if (BuildConfig.FIREBASE_STORAGE_BUCKET.isNotBlank()) {
                builder.setStorageBucket(BuildConfig.FIREBASE_STORAGE_BUCKET)
            }
            if (BuildConfig.FIREBASE_GCM_SENDER_ID.isNotBlank()) {
                builder.setGcmSenderId(BuildConfig.FIREBASE_GCM_SENDER_ID)
            }
            runCatching {
                FirebaseApp.initializeApp(this, builder.build())
            }.onSuccess {
                firebaseConfigured = true
                firebaseConfigSource = "local.properties / BuildConfig"
            }
        } else {
            firebaseConfigured = false
            firebaseConfigSource = "Demo / Offline"
        }

        if (firebaseConfigured) {
            // Debug builds attest with a debug token: the SDK prints it once to logcat
            // ("Firebase App Check debug token: …"), and it must be registered in the
            // Firebase console before cloud answers pass App Check. Release builds use
            // Play Integrity.
            runCatching {
                Firebase.appCheck.installAppCheckProviderFactory(
                    if (BuildConfig.DEBUG) {
                        DebugAppCheckProviderFactory.getInstance()
                    } else {
                        PlayIntegrityAppCheckProviderFactory.getInstance()
                    }
                )
            }.onSuccess {
                DebugLog.i("App Check uses the debug provider in this debug build.")
            }.onFailure { err ->
                DebugLog.w("App Check failed to start.", err)
            }
            runCatching {
                Firebase.firestore.firestoreSettings = firestoreSettings {
                    setLocalCacheSettings(persistentCacheSettings {})
                }
            }
        }
    }
}
