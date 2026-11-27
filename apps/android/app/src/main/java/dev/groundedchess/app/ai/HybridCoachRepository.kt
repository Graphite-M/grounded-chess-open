@file:OptIn(PublicPreviewAPI::class)

package dev.groundedchess.app.ai

import com.google.firebase.Firebase
import com.google.firebase.ai.DownloadStatus
import com.google.firebase.ai.GenerativeModel
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.OnDeviceModelOption
import com.google.firebase.ai.OnDeviceModelStatus
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.APINotConfiguredException
import com.google.firebase.ai.type.ContentBlockedException
import com.google.firebase.ai.type.FinishReason
import com.google.firebase.ai.type.FirebaseAIOnDeviceInvalidRequestException
import com.google.firebase.ai.type.FirebaseAIOnDeviceNotAvailableException
import com.google.firebase.ai.type.FirebaseAIOnDeviceUnknownException
import com.google.firebase.ai.type.GenerateContentResponse
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.InvalidAPIKeyException
import com.google.firebase.ai.type.PermissionMissingException
import com.google.firebase.ai.type.PromptBlockedException
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.QuotaExceededException
import com.google.firebase.ai.type.RequestTimeoutException
import com.google.firebase.ai.type.ResponseStoppedException
import com.google.firebase.ai.type.ServiceDisabledException
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import com.google.firebase.ai.type.thinkingConfig
import dev.groundedchess.app.DebugLog
import dev.groundedchess.app.chess.ChessEngine
import dev.groundedchess.app.data.HybridCoachResult
import dev.groundedchess.app.data.InferenceOrigin
import dev.groundedchess.app.data.OnDeviceDownloadState
import dev.groundedchess.app.data.RemoteConfigSnapshot
import dev.groundedchess.app.data.SyncedGame
import dev.groundedchess.app.data.TrainingExercise
import dev.groundedchess.app.data.UserInferenceMode
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException

/** Where a model call ran. */
private enum class AttemptPlace { ON_DEVICE, IN_CLOUD }

/** One model call: an SDK inference mode and the cloud model it may use. */
private data class ModelAttempt(val mode: InferenceMode, val cloudModel: String)

private sealed interface AttemptOutcome {
    data class Answer(val text: String, val place: AttemptPlace, val cloudModel: String) : AttemptOutcome

    /** A call that threw, timed out, or returned an empty or cut-off answer. */
    data class Failure(
        val reason: String,
        val place: AttemptPlace,
        val cloudModel: String,
        val tryAnotherModel: Boolean,
        val retrySameAfterMs: Long?
    ) : AttemptOutcome
}

private data class ChainResult(
    val answer: AttemptOutcome.Answer?,
    val notes: List<String>,
    val latencyMs: Long,
    val onDeviceStatus: String
)

class HybridCoachRepository(
    private val isFirebaseConfigured: () -> Boolean
) {

    /** Runs model calls so a call past its deadline can be abandoned and cancelled. */
    private val callScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /**
     * The cloud side gets the answer budget plus the model's thinking headroom
     * and its thinking level (see CloudModelPolicy), the same as the web app.
     */
    private fun buildModel(
        cloudModelName: String,
        mode: InferenceMode,
        systemPrompt: String,
        answerTokens: Int
    ): GenerativeModel {
        val profile = CloudModelPolicy.profile(cloudModelName)
        return Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
            modelName = cloudModelName,
            generationConfig = generationConfig {
                maxOutputTokens = answerTokens + profile.thinkingHeadroomTokens
                profile.thinkingLevel?.let { level ->
                    thinkingConfig = thinkingConfig { thinkingLevel = level }
                }
            },
            systemInstruction = content { text(systemPrompt) },
            onDeviceConfig = OnDeviceConfig(
                mode = mode,
                maxOutputTokens = answerTokens.coerceAtMost(256),
                temperature = 0.2f,
                topK = 40,
                modelOption = OnDeviceModelOption.STABLE,
                enableThinking = false
            )
        )
    }

    private fun toSdkMode(mode: UserInferenceMode): InferenceMode = when (mode) {
        UserInferenceMode.PREFER_ON_DEVICE -> InferenceMode.PREFER_ON_DEVICE
        UserInferenceMode.ONLY_ON_DEVICE -> InferenceMode.ONLY_ON_DEVICE
        UserInferenceMode.PREFER_IN_CLOUD -> InferenceMode.PREFER_IN_CLOUD
    }

    suspend fun checkOnDeviceStatus(remoteConfig: RemoteConfigSnapshot): OnDeviceDownloadState {
        if (!isFirebaseConfigured()) {
            return OnDeviceDownloadState(
                statusLabel = "Unavailable (Demo Mode)",
                message = "Add google-services.json or local.properties Firebase keys to enable AICore & Cloud Fallback."
            )
        }
        return runCatching {
            val model = buildModel(
                cloudModelName = remoteConfig.cloudFallbackModel,
                mode = InferenceMode.PREFER_ON_DEVICE,
                systemPrompt = DRILL_SYSTEM_PROMPT,
                answerTokens = DRILL_ANSWER_TOKENS
            )
            val ext = model.onDeviceExtension
            val status = ext?.checkStatus()
            val modelName = runCatching { ext?.getModelName() }.getOrNull()
            OnDeviceDownloadState(
                statusLabel = formatStatus(status),
                modelName = modelName,
                isDownloading = status == OnDeviceModelStatus.DOWNLOADING
            )
        }.getOrElse { err ->
            OnDeviceDownloadState(
                statusLabel = "Unavailable",
                message = err.localizedMessage ?: "AICore check unavailable on this device."
            )
        }
    }

    fun warmUpOrDownloadOnDevice(remoteConfig: RemoteConfigSnapshot): Flow<OnDeviceDownloadState> = flow {
        if (!isFirebaseConfigured()) {
            emit(
                OnDeviceDownloadState(
                    statusLabel = "Unavailable (Demo Mode)",
                    message = "Configure Firebase project credentials to download or warm up Gemini Nano."
                )
            )
            return@flow
        }

        val model = runCatching {
            buildModel(
                cloudModelName = remoteConfig.cloudFallbackModel,
                mode = InferenceMode.PREFER_ON_DEVICE,
                systemPrompt = DRILL_SYSTEM_PROMPT,
                answerTokens = DRILL_ANSWER_TOKENS
            )
        }.getOrElse { err ->
            emit(
                OnDeviceDownloadState(
                    statusLabel = "Unavailable",
                    message = err.localizedMessage ?: "Unable to initialize Firebase AI model."
                )
            )
            return@flow
        }

        val ext = model.onDeviceExtension
        if (ext == null) {
            emit(
                OnDeviceDownloadState(
                    statusLabel = "Unavailable",
                    message = "On-device AICore extension not available on this device."
                )
            )
            return@flow
        }

        val status = runCatching { ext.checkStatus() }.getOrNull()
        val modelName = runCatching { ext.getModelName() }.getOrNull()

        when (status) {
            OnDeviceModelStatus.AVAILABLE -> {
                emit(OnDeviceDownloadState(statusLabel = "Warming Up…", modelName = modelName))
                runCatching { ext.warmUp() }
                    .onSuccess {
                        emit(
                            OnDeviceDownloadState(
                                statusLabel = "Available (Warmed Up)",
                                modelName = modelName,
                                message = "Gemini Nano is loaded in memory."
                            )
                        )
                    }
                    .onFailure { err ->
                        emit(
                            OnDeviceDownloadState(
                                statusLabel = "Available",
                                modelName = modelName,
                                message = err.localizedMessage
                            )
                        )
                    }
            }
            OnDeviceModelStatus.DOWNLOADABLE, OnDeviceModelStatus.DOWNLOADING -> {
                var totalBytes = 0L
                runCatching {
                    ext.download().collect { dl ->
                        when (dl) {
                            is DownloadStatus.DownloadStarted -> {
                                totalBytes = dl.bytesToDownload
                                emit(
                                    OnDeviceDownloadState(
                                        statusLabel = "Downloading",
                                        modelName = modelName,
                                        isDownloading = true,
                                        bytesDownloaded = 0L,
                                        totalBytes = totalBytes
                                    )
                                )
                            }
                            is DownloadStatus.DownloadInProgress -> {
                                emit(
                                    OnDeviceDownloadState(
                                        statusLabel = "Downloading",
                                        modelName = modelName,
                                        isDownloading = true,
                                        bytesDownloaded = dl.totalBytesDownloaded,
                                        totalBytes = totalBytes
                                    )
                                )
                            }
                            is DownloadStatus.DownloadCompleted -> {
                                runCatching { ext.warmUp() }
                                emit(
                                    OnDeviceDownloadState(
                                        statusLabel = "Available (Ready)",
                                        modelName = modelName,
                                        isDownloading = false,
                                        bytesDownloaded = totalBytes,
                                        totalBytes = totalBytes,
                                        message = "Gemini Nano downloaded and ready."
                                    )
                                )
                            }
                            is DownloadStatus.DownloadFailed -> {
                                emit(
                                    OnDeviceDownloadState(
                                        statusLabel = "Download Failed",
                                        modelName = modelName,
                                        isDownloading = false,
                                        message = dl.exception.localizedMessage
                                    )
                                )
                            }
                        }
                    }
                }.onFailure { err ->
                    emit(
                        OnDeviceDownloadState(
                            statusLabel = "Unavailable",
                            modelName = modelName,
                            message = err.localizedMessage
                        )
                    )
                }
            }
            else -> {
                emit(
                    OnDeviceDownloadState(
                        statusLabel = formatStatus(status),
                        modelName = modelName,
                        message = "Device does not support AICore Gemini Nano; Hybrid SDK will route to ${remoteConfig.cloudFallbackModel}."
                    )
                )
            }
        }
    }

    suspend fun askDrillCoach(
        exercise: TrainingExercise,
        hintStage: Int,
        solved: Boolean,
        userMode: UserInferenceMode,
        remoteConfig: RemoteConfigSnapshot
    ): HybridCoachResult {
        val groundedFacts = ChessEngine.extractGroundedFacts(exercise.fen, exercise.solutionUci)
        val prompt = buildString {
            appendLine("Theme: ${exercise.theme}")
            appendLine("FEN: ${exercise.fen}")
            appendLine("Verified facts (do NOT invent any other moves):")
            groundedFacts.forEach { appendLine("- $it") }
            if (solved) {
                appendLine("The student just solved this drill with ${exercise.solutionSan}. Give a concise 2-sentence explanation of why the tactic works using only the verified facts.")
            } else {
                appendLine("The student has NOT solved this drill yet (hint stage $hintStage/3). Do NOT reveal the exact destination square or SAN move. Give a crisp 2-sentence Socratic nudge pointing to the tactical pattern.")
            }
        }

        if (!isFirebaseConfigured()) {
            return buildOfflineDrillFallback(exercise, groundedFacts, solved, NOT_CONFIGURED_NOTE)
        }

        // The answer may name only the drill's solution and moves in its checked
        // facts; before the drill is solved it must not name the solution at all.
        val allowedSans = listOf(exercise.solutionSan) + MoveCheck.sanTokens(groundedFacts.joinToString("\n"))
        val chain = runModelChain(
            first = ModelAttempt(toSdkMode(userMode), remoteConfig.cloudFallbackModel),
            fastModel = remoteConfig.cloudFallbackModel,
            systemPrompt = DRILL_SYSTEM_PROMPT,
            prompt = prompt,
            answerTokens = DRILL_ANSWER_TOKENS,
            deadlineMs = CloudModelPolicy.COACH_DEADLINE_MS,
            check = { text ->
                val unverified = MoveCheck.unverifiedMoves(text, allowedSans)
                    .map { "named a move not in the drill's checked facts ($it)" }
                val spoiler = if (!solved && MoveCheck.namesMove(text, exercise.solutionSan)) {
                    listOf("gave away the solution before the drill was solved")
                } else {
                    emptyList()
                }
                unverified + spoiler
            }
        )
        val answer = chain.answer
        if (answer != null) return answeredResult(answer, chain)
        return buildOfflineDrillFallback(
            exercise = exercise,
            facts = groundedFacts,
            solved = solved,
            note = offlineNote(chain.notes),
            statusLabel = chain.onDeviceStatus,
            latencyMs = chain.latencyMs
        )
    }

    suspend fun generateDeepStudyPlan(
        game: SyncedGame,
        remoteConfig: RemoteConfigSnapshot
    ): HybridCoachResult {
        val prompt = buildString {
            appendLine("Game: ${game.title}")
            val accuracyWhite = game.accuracyWhite
            val accuracyBlack = game.accuracyBlack
            if (accuracyWhite != null && accuracyBlack != null) {
                appendLine("Accuracy from the web app's engine review: White $accuracyWhite%, Black $accuracyBlack%.")
            }
            game.criticalCount?.let { appendLine("Mistakes and big mistakes in that review: $it") }
            if (game.isSample) {
                appendLine("This is a sample game with no engine review on this device: state no accuracy, count or other figure.")
            }
            if (!game.deepReviewSummary.isNullOrBlank()) {
                appendLine("Summary: ${game.deepReviewSummary}")
            }
            if (game.pgn.isNotBlank()) {
                appendLine("PGN: ${game.pgn.take(1200)}")
            }
            appendLine("Produce a concise 3-bullet study plan focusing on the main tactical and positional takeaway from this game. Name only moves from the PGN, in plain English. Keep it under 90 words.")
        }
        val gameMoves = MoveCheck.sanTokens(game.pgn)

        if (!isFirebaseConfigured()) {
            return buildOfflineGamePlanFallback(game, NOT_CONFIGURED_NOTE)
        }

        val chain = runModelChain(
            first = ModelAttempt(InferenceMode.PREFER_IN_CLOUD, remoteConfig.cloudDeepReviewModel),
            fastModel = remoteConfig.cloudFallbackModel,
            systemPrompt = DEEP_REVIEW_SYSTEM_PROMPT,
            prompt = prompt,
            answerTokens = STUDY_PLAN_ANSWER_TOKENS,
            deadlineMs = CloudModelPolicy.REVIEW_DEADLINE_MS,
            check = { text ->
                MoveCheck.unverifiedMoves(text, gameMoves).map { "named a move not in this game ($it)" }
            }
        )
        val answer = chain.answer
        if (answer != null) return answeredResult(answer, chain)
        return buildOfflineGamePlanFallback(
            game = game,
            note = offlineNote(chain.notes),
            statusLabel = chain.onDeviceStatus,
            latencyMs = chain.latencyMs
        )
    }

    /**
     * Asks the first model, then, after a failure, the cloud (after the device),
     * the fast cloud model (after another cloud model), or the same busy model
     * once more; at most three calls, each within its deadline. Only a complete
     * answer that passes `check` counts: an empty, cut-off or rejected one is a
     * failure, never shown under a model name. A rejected Gemini Nano answer is
     * followed by the cloud (unless the mode is on-device only); a rejected
     * cloud answer ends the chain.
     */
    private suspend fun runModelChain(
        first: ModelAttempt,
        fastModel: String,
        systemPrompt: String,
        prompt: String,
        answerTokens: Int,
        deadlineMs: Long,
        check: (String) -> List<String>
    ): ChainResult {
        val notes = mutableListOf<String>()
        val cloudCalls = mutableMapOf<String, Int>()
        var statusLabel = "Unavailable"
        var answer: AttemptOutcome.Answer? = null
        var next: ModelAttempt? = first
        var attemptsMade = 0
        val startedNs = System.nanoTime()

        while (true) {
            val attempt = next ?: break
            attemptsMade++
            val model = try {
                buildModel(attempt.cloudModel, attempt.mode, systemPrompt, answerTokens)
            } catch (err: IllegalStateException) {
                DebugLog.w("Firebase AI Logic could not start.", err)
                notes += "Firebase AI Logic could not start (${shortMessage(err.message.orEmpty())})."
                break
            }
            val deviceStatus = if (attempt.mode == InferenceMode.ONLY_IN_CLOUD) {
                null
            } else {
                runCatching { model.onDeviceExtension?.checkStatus() }.getOrNull()
            }
            if (attemptsMade == 1) statusLabel = formatStatus(deviceStatus)

            val outcome = checked(callOnce(model, attempt, deviceStatus, prompt, deadlineMs), check)
            val place = when (outcome) {
                is AttemptOutcome.Answer -> outcome.place
                is AttemptOutcome.Failure -> outcome.place
            }
            if (place == AttemptPlace.IN_CLOUD) {
                cloudCalls[attempt.cloudModel] = (cloudCalls[attempt.cloudModel] ?: 0) + 1
            }
            when (outcome) {
                is AttemptOutcome.Answer -> {
                    answer = outcome
                    next = null
                }
                is AttemptOutcome.Failure -> {
                    notes += outcome.reason
                    DebugLog.w("Model call failed: ${outcome.reason}")
                    val following = nextAttempt(outcome, first, fastModel, attemptsMade, cloudCalls)
                    val retryWait = outcome.retrySameAfterMs
                    if (following != null && following.cloudModel == outcome.cloudModel && retryWait != null) {
                        delay(retryWait)
                    }
                    next = following
                }
            }
        }
        val latencyMs = (System.nanoTime() - startedNs) / 1_000_000
        return ChainResult(answer, notes, latencyMs, statusLabel)
    }

    /** Turns an answer that fails the move check into a failure with the reason in plain English. */
    private fun checked(outcome: AttemptOutcome, check: (String) -> List<String>): AttemptOutcome {
        if (outcome !is AttemptOutcome.Answer) return outcome
        val problems = check(outcome.text)
        if (problems.isEmpty()) return outcome
        val who = if (outcome.place == AttemptPlace.ON_DEVICE) "On-device answer" else "Cloud answer"
        return AttemptOutcome.Failure(
            reason = "$who rejected: it ${problems.joinToString(" and ")}.",
            place = outcome.place,
            cloudModel = outcome.cloudModel,
            tryAnotherModel = false,
            retrySameAfterMs = null
        )
    }

    private fun nextAttempt(
        failure: AttemptOutcome.Failure,
        first: ModelAttempt,
        fastModel: String,
        attemptsMade: Int,
        cloudCalls: Map<String, Int>
    ): ModelAttempt? {
        if (first.mode == InferenceMode.ONLY_ON_DEVICE || attemptsMade >= CloudModelPolicy.MAX_MODEL_ATTEMPTS) {
            return null
        }
        fun callsTo(model: String) = cloudCalls[model] ?: 0
        if (failure.place == AttemptPlace.ON_DEVICE) {
            return if (callsTo(first.cloudModel) == 0) ModelAttempt(InferenceMode.ONLY_IN_CLOUD, first.cloudModel) else null
        }
        if (failure.tryAnotherModel && failure.cloudModel != fastModel && callsTo(fastModel) == 0) {
            return ModelAttempt(InferenceMode.ONLY_IN_CLOUD, fastModel)
        }
        if (failure.retrySameAfterMs != null && callsTo(failure.cloudModel) < 2) {
            return ModelAttempt(InferenceMode.ONLY_IN_CLOUD, failure.cloudModel)
        }
        return null
    }

    /** One model call within its deadline; a call past the deadline is cancelled. */
    private suspend fun callOnce(
        model: GenerativeModel,
        attempt: ModelAttempt,
        deviceStatus: OnDeviceModelStatus?,
        prompt: String,
        deadlineMs: Long
    ): AttemptOutcome {
        // PREFER_ON_DEVICE uses Gemini Nano exactly when AICore reports it available.
        val expectedPlace = when (attempt.mode) {
            InferenceMode.ONLY_ON_DEVICE -> AttemptPlace.ON_DEVICE
            InferenceMode.PREFER_ON_DEVICE ->
                if (deviceStatus == OnDeviceModelStatus.AVAILABLE) AttemptPlace.ON_DEVICE else AttemptPlace.IN_CLOUD
            else -> AttemptPlace.IN_CLOUD
        }
        val call = callScope.async { model.generateContent(prompt) }
        val response: GenerateContentResponse = try {
            withTimeoutOrNull(deadlineMs) { call.await() } ?: run {
                call.cancel()
                return failure(
                    "${modelName(expectedPlace, attempt.cloudModel)} did not answer within ${deadlineMs / 1000} s.",
                    expectedPlace,
                    attempt.cloudModel
                )
            }
        } catch (err: CancellationException) {
            call.cancel()
            throw err
        } catch (err: ResponseStoppedException) {
            return describeStopped(err.response, expectedPlace, attempt.cloudModel)
        } catch (err: Exception) {
            DebugLog.w("Model call threw", err)
            return describeException(err, attempt, expectedPlace)
        }

        val place = if (response.inferenceSource == InferenceSource.ON_DEVICE) AttemptPlace.ON_DEVICE else AttemptPlace.IN_CLOUD
        val finishReason = response.candidates.firstOrNull()?.finishReason
        if (finishReason != null && finishReason != FinishReason.STOP) {
            return describeStopped(response, place, attempt.cloudModel)
        }
        val text = response.text?.trim().orEmpty()
        if (text.isBlank()) {
            return failure("${modelName(place, attempt.cloudModel)} returned an empty answer.", place, attempt.cloudModel)
        }
        return AttemptOutcome.Answer(text, place, attempt.cloudModel)
    }

    /** An answer that stopped early (cut off at the output limit, blocked, ...). */
    private fun describeStopped(
        response: GenerateContentResponse,
        place: AttemptPlace,
        cloudModel: String
    ): AttemptOutcome.Failure {
        val name = modelName(place, cloudModel)
        val finishReason = response.candidates.firstOrNull()?.finishReason
        val wroteNothing = response.text.isNullOrBlank()
        val reason = when {
            finishReason == FinishReason.MAX_TOKENS && wroteNothing ->
                "$name used its whole output limit before writing an answer."
            finishReason == FinishReason.MAX_TOKENS ->
                "$name hit its output limit before finishing."
            else -> "$name stopped its answer early (${finishReason?.name ?: "no reason given"})."
        }
        return failure(reason, place, cloudModel)
    }

    /** Plain-English reason for a call that threw, and what is worth trying next. */
    private fun describeException(
        err: Exception,
        attempt: ModelAttempt,
        expectedPlace: AttemptPlace
    ): AttemptOutcome.Failure {
        val message = err.message.orEmpty()
        val onDevice = err is FirebaseAIOnDeviceNotAvailableException ||
            err is FirebaseAIOnDeviceInvalidRequestException ||
            err is FirebaseAIOnDeviceUnknownException ||
            attempt.mode == InferenceMode.ONLY_ON_DEVICE
        if (onDevice) {
            return failure("Gemini Nano could not answer (${shortMessage(message)}).", AttemptPlace.ON_DEVICE, attempt.cloudModel)
        }
        val name = attempt.cloudModel
        val cloud = AttemptPlace.IN_CLOUD
        return when {
            err is QuotaExceededException ->
                failure("$name is over its request quota (429).", cloud, name)
            err is RequestTimeoutException ->
                failure("$name took too long to answer.", cloud, name)
            APP_CHECK_PATTERN.containsMatchIn(message) ->
                failure("App Check rejected the request to $name.", cloud, name, tryAnotherModel = false)
            err is ServiceDisabledException || err is APINotConfiguredException ->
                failure("Firebase AI Logic is not enabled for this project.", cloud, name, tryAnotherModel = false)
            err is InvalidAPIKeyException ->
                failure("The Firebase API key was rejected.", cloud, name, tryAnotherModel = false)
            err is PermissionMissingException || PERMISSION_PATTERN.containsMatchIn(message) ->
                failure("$name refused access (403).", cloud, name, tryAnotherModel = false)
            OVERLOAD_PATTERN.containsMatchIn(message) ->
                failure("$name is overloaded right now.", cloud, name, retrySameAfterMs = OVERLOAD_RETRY_WAIT_MS)
            NOT_FOUND_PATTERN.containsMatchIn(message) ->
                failure("$name is not available to this project (404).", cloud, name)
            err is PromptBlockedException || err is ContentBlockedException ->
                failure("$name blocked its answer.", cloud, name)
            err is IOException || err.cause is IOException ->
                failure("Could not reach the cloud (network error).", cloud, name, tryAnotherModel = false)
            else ->
                failure("${modelName(expectedPlace, name)} failed (${shortMessage(message)}).", expectedPlace, name)
        }
    }

    private fun failure(
        reason: String,
        place: AttemptPlace,
        cloudModel: String,
        tryAnotherModel: Boolean = true,
        retrySameAfterMs: Long? = null
    ) = AttemptOutcome.Failure(reason, place, cloudModel, tryAnotherModel, retrySameAfterMs)

    private fun modelName(place: AttemptPlace, cloudModel: String): String =
        if (place == AttemptPlace.ON_DEVICE) ON_DEVICE_MODEL_NAME else cloudModel

    /** The first sentence of an SDK message, kept short for the screen. */
    private fun shortMessage(message: String): String {
        val first = message.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
        val sentence = first.substringBefore(". ").trimEnd('.')
        return when {
            sentence.isEmpty() -> "no details"
            sentence.length > 140 -> sentence.take(137) + "…"
            else -> sentence
        }
    }

    private fun answeredResult(answer: AttemptOutcome.Answer, chain: ChainResult): HybridCoachResult {
        val onDevice = answer.place == AttemptPlace.ON_DEVICE
        val name = modelName(answer.place, answer.cloudModel)
        return HybridCoachResult(
            text = answer.text,
            origin = if (onDevice) InferenceOrigin.ON_DEVICE else InferenceOrigin.IN_CLOUD,
            modelLabel = name,
            latencyMs = chain.latencyMs,
            onDeviceStatus = chain.onDeviceStatus,
            fallbackNote = if (chain.notes.isEmpty()) null else (chain.notes + "$name answered instead.").joinToString(" "),
            movesChecked = true
        )
    }

    private fun offlineNote(notes: List<String>): String =
        (notes + "The offline coach answered.").joinToString(" ")

    private fun buildOfflineDrillFallback(
        exercise: TrainingExercise,
        facts: List<String>,
        solved: Boolean,
        note: String,
        statusLabel: String = "Unavailable",
        latencyMs: Long = 2L
    ): HybridCoachResult {
        val text = if (solved) {
            facts.drop(1).take(3).joinToString(" ")
        } else {
            "Pattern: ${exercise.theme}. Check forcing moves (checks and captures) for ${if (exercise.sideToMove == "w") "White" else "Black"} before committing to quiet moves."
        }
        return HybridCoachResult(
            text = text,
            origin = InferenceOrigin.OFFLINE_GROUNDED,
            modelLabel = OFFLINE_COACH_LABEL,
            latencyMs = latencyMs,
            onDeviceStatus = statusLabel,
            fallbackNote = note
        )
    }

    private fun buildOfflineGamePlanFallback(
        game: SyncedGame,
        note: String,
        statusLabel: String = "Unavailable",
        latencyMs: Long = 3L
    ): HybridCoachResult {
        val summary = game.deepReviewSummary
            ?: game.criticalCount?.let { "Review the $it moments where the engine's evaluation swung." }
            ?: "Replay the game and mark the moves where the balance changed."
        val accuracyWhite = game.accuracyWhite
        val accuracyBlack = game.accuracyBlack
        val text = buildString {
            appendLine("• Key takeaway: $summary")
            if (accuracyWhite != null && accuracyBlack != null) {
                appendLine("• Accuracy: White $accuracyWhite%, Black $accuracyBlack% in the web app's review; replay the turning points before checking the engine.")
            } else {
                appendLine("• Replay the turning points yourself before checking an engine: this game has no engine review on this device.")
            }
            append("• Next drill: practise king safety and forcing moves (checks and captures) in the Drills tab.")
        }
        return HybridCoachResult(
            text = text,
            origin = InferenceOrigin.OFFLINE_GROUNDED,
            modelLabel = OFFLINE_COACH_LABEL,
            latencyMs = latencyMs,
            onDeviceStatus = statusLabel,
            fallbackNote = note
        )
    }

    private fun formatStatus(status: OnDeviceModelStatus?): String = when (status) {
        OnDeviceModelStatus.AVAILABLE -> "Available"
        OnDeviceModelStatus.DOWNLOADABLE -> "Downloadable"
        OnDeviceModelStatus.DOWNLOADING -> "Downloading"
        OnDeviceModelStatus.UNAVAILABLE -> "Unavailable"
        null -> "Unavailable"
        else -> status.toString()
    }

    companion object {
        private const val ON_DEVICE_MODEL_NAME = "Gemini Nano"
        private const val OFFLINE_COACH_LABEL = "Offline coach (no AI)"
        private const val NOT_CONFIGURED_NOTE =
            "Firebase is not set up in this build, so no model was asked. The offline coach answered."
        private const val DRILL_ANSWER_TOKENS = 320
        private const val STUDY_PLAN_ANSWER_TOKENS = 600
        private const val OVERLOAD_RETRY_WAIT_MS = 1_000L
        private val APP_CHECK_PATTERN = Regex("app ?check", RegexOption.IGNORE_CASE)
        private val PERMISSION_PATTERN = Regex("PERMISSION_DENIED|\\b40[13]\\b|UNAUTHENTICATED")
        private val OVERLOAD_PATTERN = Regex("\\b50[0-9]\\b|UNAVAILABLE|INTERNAL|overloaded|high demand", RegexOption.IGNORE_CASE)
        private val NOT_FOUND_PATTERN = Regex("\\b404\\b|NOT_FOUND")
        private const val DRILL_SYSTEM_PROMPT =
            "You are a concise, grounded chess coach. Reference ONLY the verified facts and moves provided in the prompt. Never invent moves or variations."
        private const val DEEP_REVIEW_SYSTEM_PROMPT =
            "You are a grounded chess coach synthesizing a short, actionable study plan strictly from the provided PGN and accuracy metrics."
    }
}
