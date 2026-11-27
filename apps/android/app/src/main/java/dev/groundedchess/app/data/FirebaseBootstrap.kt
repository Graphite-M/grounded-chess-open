package dev.groundedchess.app.data

import com.google.firebase.Firebase
import com.google.firebase.auth.auth
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.SetOptions
import com.google.firebase.firestore.firestore
import com.google.firebase.remoteconfig.remoteConfig
import com.google.firebase.remoteconfig.remoteConfigSettings
import dev.groundedchess.app.BuildConfig
import dev.groundedchess.app.DebugLog
import dev.groundedchess.app.GroundedChessApplication
import dev.groundedchess.app.ai.CloudModelPolicy
import kotlinx.coroutines.tasks.await
import kotlin.math.roundToInt

class FirebaseBootstrap(private val app: GroundedChessApplication) {

    private var exercisesListener: ListenerRegistration? = null
    private var gamesListener: ListenerRegistration? = null

    val isConfigured: Boolean
        get() = app.firebaseConfigured

    fun currentStatus(
        syncedExerciseCount: Int = 0,
        syncedGameCount: Int = 0
    ): FirebaseStatusSnapshot {
        val uid = if (isConfigured) runCatching { Firebase.auth.currentUser?.uid }.getOrNull() else null
        return FirebaseStatusSnapshot(
            configured = isConfigured,
            configSource = app.firebaseConfigSource,
            appCheckProvider = if (BuildConfig.DEBUG) "DebugAppCheckProvider" else "PlayIntegrity",
            authUid = uid,
            firestoreCacheEnabled = true,
            syncedExerciseCount = syncedExerciseCount,
            syncedGameCount = syncedGameCount
        )
    }

    suspend fun ensureSignedIn(): String? {
        if (!isConfigured) return null
        return runCatching {
            val existing = Firebase.auth.currentUser
            if (existing != null) {
                existing.uid
            } else {
                Firebase.auth.signInAnonymously().await().user?.uid
            }
        }.getOrNull()
    }

    suspend fun fetchRemoteConfig(): RemoteConfigSnapshot {
        val defaults = RemoteConfigSnapshot()
        if (!isConfigured) return defaults
        return runCatching {
            val rc = Firebase.remoteConfig
            rc.setConfigSettingsAsync(
                remoteConfigSettings {
                    minimumFetchIntervalInSeconds = if (BuildConfig.DEBUG) 60L else 3600L
                }
            ).await()
            rc.setDefaultsAsync(
                mapOf(
                    "hybrid_inference_mode" to defaults.hybridInferenceMode,
                    "cloud_fallback_model" to defaults.cloudFallbackModel,
                    "cloud_deep_review_model" to defaults.cloudDeepReviewModel,
                    "deep_review_min_moves" to defaults.deepReviewMinMoves.toLong()
                )
            ).await()
            val activated = rc.fetchAndActivate().await()
            RemoteConfigSnapshot(
                hybridInferenceMode = rc.getString("hybrid_inference_mode").ifBlank { defaults.hybridInferenceMode },
                // Only allowed model ids are used; anything else falls back to gemini-3.5-flash-lite.
                cloudFallbackModel = CloudModelPolicy.sanitize(rc.getString("cloud_fallback_model")),
                cloudDeepReviewModel = CloudModelPolicy.sanitize(rc.getString("cloud_deep_review_model")),
                deepReviewMinMoves = rc.getLong("deep_review_min_moves").toInt().takeIf { it > 0 } ?: defaults.deepReviewMinMoves,
                lastFetchedAtMs = System.currentTimeMillis(),
                source = if (activated) "Remote Config (Live)" else "Remote Config (Cached)"
            )
        }.getOrElse { err ->
            DebugLog.w("Remote Config fetch failed; using the defaults.", err)
            defaults
        }
    }

    fun observeExercises(uid: String, onUpdate: (List<TrainingExercise>) -> Unit) {
        if (!isConfigured) return
        exercisesListener?.remove()
        exercisesListener = Firebase.firestore
            .collection("users")
            .document(uid)
            .collection("exercises")
            .addSnapshotListener { snapshot, error ->
                if (error != null || snapshot == null) return@addSnapshotListener
                val list = snapshot.documents.mapNotNull { doc ->
                    val fen = doc.getString("fen") ?: return@mapNotNull null
                    val solutionUci = doc.getString("solutionUci") ?: return@mapNotNull null
                    val alts = (doc.get("altSolutionsUci") as? List<*>)
                        ?.mapNotNull { it as? String }
                        ?: emptyList()
                    TrainingExercise(
                        id = doc.id,
                        fen = fen,
                        sideToMove = doc.getString("sideToMove") ?: "w",
                        solutionUci = solutionUci,
                        solutionSan = doc.getString("solutionSan") ?: solutionUci,
                        altSolutionsUci = alts,
                        theme = doc.getString("theme") ?: "Synced Mistake Drill",
                        source = doc.getString("source") ?: "game_mistake",
                        gameTitle = doc.getString("gameTitle"),
                        evalGainCp = doc.getLong("evalGainCp")?.toInt(),
                        dueAt = doc.getLong("dueAt") ?: 0L,
                        intervalIndex = doc.getLong("intervalIndex")?.toInt() ?: 0,
                        attempts = doc.getLong("attempts")?.toInt() ?: 0,
                        solved = doc.getLong("solved")?.toInt() ?: 0,
                        lastResult = doc.getString("lastResult"),
                        updatedAt = doc.getLong("updatedAt") ?: 0L
                    )
                }
                onUpdate(list)
            }
    }

    fun observeGames(uid: String, onUpdate: (List<SyncedGame>) -> Unit) {
        if (!isConfigured) return
        gamesListener?.remove()
        gamesListener = Firebase.firestore
            .collection("users")
            .document(uid)
            .collection("games")
            .addSnapshotListener { snapshot, error ->
                if (error != null || snapshot == null) return@addSnapshotListener
                val list = snapshot.documents.mapNotNull { doc ->
                    val title = doc.getString("title") ?: return@mapNotNull null
                    SyncedGame(
                        id = doc.id,
                        title = title,
                        pgn = doc.getString("pgn") ?: "",
                        // A missing figure stays missing (shown as nothing), never 0.
                        accuracyWhite = doc.getDouble("accuracyWhite")?.roundToInt(),
                        accuracyBlack = doc.getDouble("accuracyBlack")?.roundToInt(),
                        criticalCount = doc.getLong("criticalCount")?.toInt(),
                        deepReviewSummary = doc.getString("deepReviewSummary"),
                        updatedAt = doc.getLong("updatedAt") ?: 0L,
                        platform = doc.getString("platform") ?: "web"
                    )
                }.sortedByDescending { it.updatedAt }
                onUpdate(list)
            }
    }

    suspend fun saveExerciseProgress(uid: String, exercise: TrainingExercise) {
        if (!isConfigured) return
        runCatching {
            val payload = mapOf(
                "fen" to exercise.fen,
                "sideToMove" to exercise.sideToMove,
                "solutionUci" to exercise.solutionUci,
                "solutionSan" to exercise.solutionSan,
                "altSolutionsUci" to exercise.altSolutionsUci,
                "theme" to exercise.theme,
                "source" to exercise.source,
                "gameTitle" to exercise.gameTitle,
                "evalGainCp" to exercise.evalGainCp,
                "dueAt" to exercise.dueAt,
                "intervalIndex" to exercise.intervalIndex,
                "attempts" to exercise.attempts,
                "solved" to exercise.solved,
                "lastResult" to exercise.lastResult,
                "updatedAt" to exercise.updatedAt
            )
            Firebase.firestore
                .collection("users")
                .document(uid)
                .collection("exercises")
                .document(exercise.id)
                .set(payload, SetOptions.merge())
                .await()
        }
    }

    suspend fun saveTelemetrySummary(uid: String, onDeviceCalls: Int, cloudCalls: Int) {
        if (!isConfigured) return
        runCatching {
            val payload = mapOf(
                "totalOnDeviceCalls" to onDeviceCalls,
                "totalCloudCalls" to cloudCalls,
                "lastPlatform" to "android",
                "updatedAt" to System.currentTimeMillis()
            )
            Firebase.firestore
                .collection("users")
                .document(uid)
                .collection("telemetry")
                .document("latest")
                .set(payload, SetOptions.merge())
                .await()
        }
    }

    fun detachListeners() {
        exercisesListener?.remove()
        gamesListener?.remove()
        exercisesListener = null
        gamesListener = null
    }
}
