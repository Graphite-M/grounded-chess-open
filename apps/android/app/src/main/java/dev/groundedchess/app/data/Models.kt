package dev.groundedchess.app.data

import dev.groundedchess.app.ai.CloudModelPolicy

data class TrainingExercise(
    val id: String,
    val fen: String,
    val sideToMove: String,
    val solutionUci: String,
    val solutionSan: String,
    val altSolutionsUci: List<String> = emptyList(),
    val theme: String,
    val source: String = "starter",
    val gameTitle: String? = null,
    val evalGainCp: Int? = null,
    val dueAt: Long = 0L,
    val intervalIndex: Int = 0,
    val attempts: Int = 0,
    val solved: Int = 0,
    val lastResult: String? = null,
    val updatedAt: Long = 0L
) {
    fun isDue(nowMs: Long = System.currentTimeMillis()): Boolean = dueAt <= nowMs
}

/**
 * A game for review. Accuracies and the count of mistakes come only from the
 * web app's engine review (synced through Firestore); they are null when the
 * game has no review, as for the built-in sample games (`isSample`).
 */
data class SyncedGame(
    val id: String,
    val title: String,
    val pgn: String,
    val accuracyWhite: Int?,
    val accuracyBlack: Int?,
    val criticalCount: Int?,
    val deepReviewSummary: String? = null,
    val updatedAt: Long = 0L,
    val platform: String = "web",
    val isSample: Boolean = false
)

enum class InferenceOrigin {
    ON_DEVICE,
    IN_CLOUD,
    OFFLINE_GROUNDED
}

enum class UserInferenceMode(val label: String, val remoteConfigKey: String) {
    PREFER_ON_DEVICE("Prefer On-Device", "prefer_on_device"),
    ONLY_ON_DEVICE("Only On-Device", "only_on_device"),
    PREFER_IN_CLOUD("Prefer In-Cloud", "prefer_in_cloud");

    companion object {
        fun fromRemoteConfig(value: String): UserInferenceMode = when (value.trim().lowercase()) {
            "only_on_device" -> ONLY_ON_DEVICE
            "prefer_in_cloud", "only_in_cloud" -> PREFER_IN_CLOUD
            else -> PREFER_ON_DEVICE
        }
    }
}

data class HybridCoachResult(
    val text: String,
    val origin: InferenceOrigin,
    val modelLabel: String,
    val latencyMs: Long,
    val onDeviceStatus: String,
    val fallbackNote: String? = null,
    /** A model's answer that passed the move check (`MoveCheck`); false for the offline coach. */
    val movesChecked: Boolean = false
)

data class TelemetryEvent(
    val id: String,
    val timestampMs: Long,
    val task: String,
    val origin: InferenceOrigin,
    val modelLabel: String,
    val latencyMs: Long
)

data class RemoteConfigSnapshot(
    val hybridInferenceMode: String = "prefer_on_device",
    val cloudFallbackModel: String = CloudModelPolicy.DEFAULT_MODEL,
    val cloudDeepReviewModel: String = CloudModelPolicy.DEFAULT_MODEL,
    val deepReviewMinMoves: Int = 8,
    val lastFetchedAtMs: Long? = null,
    val source: String = "Defaults"
)

data class FirebaseStatusSnapshot(
    val configured: Boolean = false,
    val configSource: String = "Demo / Offline",
    val appCheckProvider: String = "Debug",
    val authUid: String? = null,
    val firestoreCacheEnabled: Boolean = true,
    val syncedExerciseCount: Int = 0,
    val syncedGameCount: Int = 0
)

data class OnDeviceDownloadState(
    val statusLabel: String = "Checking…",
    val modelName: String? = null,
    val isDownloading: Boolean = false,
    val bytesDownloaded: Long = 0L,
    val totalBytes: Long = 0L,
    val message: String? = null
)
