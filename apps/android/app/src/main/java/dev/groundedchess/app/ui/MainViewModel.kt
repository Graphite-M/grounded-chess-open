package dev.groundedchess.app.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.groundedchess.app.GroundedChessApplication
import dev.groundedchess.app.ai.HybridCoachRepository
import dev.groundedchess.app.chess.ChessEngine
import dev.groundedchess.app.chess.ChessPosition
import dev.groundedchess.app.chess.Square
import dev.groundedchess.app.chess.StarterDrills
import dev.groundedchess.app.data.FirebaseBootstrap
import dev.groundedchess.app.data.FirebaseStatusSnapshot
import dev.groundedchess.app.data.HybridCoachResult
import dev.groundedchess.app.data.InferenceOrigin
import dev.groundedchess.app.data.OnDeviceDownloadState
import dev.groundedchess.app.data.RemoteConfigSnapshot
import dev.groundedchess.app.data.SyncedGame
import dev.groundedchess.app.data.TelemetryEvent
import dev.groundedchess.app.data.TrainingExercise
import dev.groundedchess.app.data.UserInferenceMode
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

enum class DrillFeedbackKind {
    NONE,
    CORRECT,
    WRONG
}

data class MainUiState(
    val exercises: List<TrainingExercise> = StarterDrills.EXERCISES,
    val currentExerciseIndex: Int = 0,
    val currentPosition: ChessPosition = ChessPosition.fromFen(StarterDrills.EXERCISES.first().fen),
    val selectedSquare: Square? = null,
    val legalTargets: Set<Square> = emptySet(),
    val lastMove: Pair<Square, Square>? = null,
    val boardFlipped: Boolean = false,
    val hintStage: Int = 0,
    val hintText: String? = null,
    val hintSquare: Square? = null,
    val drillFeedbackKind: DrillFeedbackKind = DrillFeedbackKind.NONE,
    val drillFeedbackText: String? = null,
    val drillSolvedCurrentAttempt: Boolean = false,
    val isAskingDrillCoach: Boolean = false,
    val drillCoachResult: HybridCoachResult? = null,

    val games: List<SyncedGame> = StarterDrills.SAMPLE_GAMES,
    val gamesSyncedFromCloud: Boolean = false,
    val loadingStudyPlanGameId: String? = null,
    val studyPlansByGameId: Map<String, HybridCoachResult> = emptyMap(),

    val inferenceMode: UserInferenceMode = UserInferenceMode.PREFER_ON_DEVICE,
    val remoteConfig: RemoteConfigSnapshot = RemoteConfigSnapshot(),
    val isFetchingRemoteConfig: Boolean = false,
    val onDeviceState: OnDeviceDownloadState = OnDeviceDownloadState(),
    val firebaseStatus: FirebaseStatusSnapshot = FirebaseStatusSnapshot(),
    val telemetryEvents: List<TelemetryEvent> = emptyList(),
    val totalOnDeviceCalls: Int = 0,
    val totalCloudCalls: Int = 0
) {
    val currentExercise: TrainingExercise
        get() = exercises.getOrElse(currentExerciseIndex) { StarterDrills.EXERCISES.first() }

    val dueCount: Int
        get() = exercises.count { it.isDue() }
}

class MainViewModel(application: Application) : AndroidViewModel(application) {

    private val app = application as GroundedChessApplication
    private val bootstrap = FirebaseBootstrap(app)
    private val coachRepo = HybridCoachRepository { bootstrap.isConfigured }

    private val _uiState = MutableStateFlow(
        MainUiState(firebaseStatus = bootstrap.currentStatus())
    )
    val uiState: StateFlow<MainUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            bootstrapServices()
        }
    }

    private suspend fun bootstrapServices() {
        val rc = bootstrap.fetchRemoteConfig()
        val modeFromRc = UserInferenceMode.fromRemoteConfig(rc.hybridInferenceMode)
        _uiState.update {
            it.copy(
                remoteConfig = rc,
                inferenceMode = modeFromRc,
                firebaseStatus = bootstrap.currentStatus(
                    syncedExerciseCount = it.firebaseStatus.syncedExerciseCount,
                    syncedGameCount = it.firebaseStatus.syncedGameCount
                )
            )
        }

        val uid = bootstrap.ensureSignedIn()
        if (uid != null) {
            _uiState.update {
                it.copy(
                    firebaseStatus = bootstrap.currentStatus(
                        syncedExerciseCount = it.firebaseStatus.syncedExerciseCount,
                        syncedGameCount = it.firebaseStatus.syncedGameCount
                    )
                )
            }
            bootstrap.observeExercises(uid) { synced ->
                mergeSyncedExercises(synced)
            }
            bootstrap.observeGames(uid) { synced ->
                _uiState.update { state ->
                    val merged = if (synced.isNotEmpty()) synced else StarterDrills.SAMPLE_GAMES
                    state.copy(
                        games = merged,
                        gamesSyncedFromCloud = synced.isNotEmpty(),
                        firebaseStatus = state.firebaseStatus.copy(syncedGameCount = synced.size)
                    )
                }
            }
        }

        refreshOnDeviceStatus()
    }

    private fun mergeSyncedExercises(synced: List<TrainingExercise>) {
        var lostCurrentDrill = false
        _uiState.update { state ->
            val syncedById = synced.associateBy { it.id }
            val merged = buildList {
                // Cloud-synced personal blunder drills first
                addAll(synced.sortedBy { it.dueAt })
                // Append any starter drills not already overridden in Firestore
                StarterDrills.EXERCISES.forEach { starter ->
                    if (starter.id !in syncedById) add(starter)
                }
            }
            // The list is re-sorted on every sync: keep the drill on the board by its
            // id, so the board and the drill that is graded stay the same one.
            val currentId = state.exercises.getOrNull(state.currentExerciseIndex)?.id
            val keptIdx = merged.indexOfFirst { it.id == currentId }
            lostCurrentDrill = keptIdx < 0 && merged.isNotEmpty()
            val safeIdx = if (keptIdx >= 0) keptIdx else 0
            state.copy(
                exercises = merged,
                currentExerciseIndex = safeIdx,
                firebaseStatus = state.firebaseStatus.copy(syncedExerciseCount = synced.size)
            )
        }
        // The drill on the board is gone: show the first one, freshly set up.
        if (lostCurrentDrill) selectExercise(0)
    }

    fun selectExercise(index: Int) {
        val state = _uiState.value
        val targetIdx = index.coerceIn(0, (state.exercises.lastIndex).coerceAtLeast(0))
        val ex = state.exercises[targetIdx]
        _uiState.update {
            it.copy(
                currentExerciseIndex = targetIdx,
                currentPosition = ChessPosition.fromFen(ex.fen),
                selectedSquare = null,
                legalTargets = emptySet(),
                lastMove = null,
                boardFlipped = ex.sideToMove == "b",
                hintStage = 0,
                hintText = null,
                hintSquare = null,
                drillFeedbackKind = DrillFeedbackKind.NONE,
                drillFeedbackText = null,
                drillSolvedCurrentAttempt = false,
                drillCoachResult = null
            )
        }
    }

    fun nextExercise() {
        val state = _uiState.value
        if (state.exercises.isEmpty()) return
        selectExercise((state.currentExerciseIndex + 1) % state.exercises.size)
    }

    fun previousExercise() {
        val state = _uiState.value
        if (state.exercises.isEmpty()) return
        val prev = if (state.currentExerciseIndex - 1 < 0) state.exercises.lastIndex else state.currentExerciseIndex - 1
        selectExercise(prev)
    }

    fun resetCurrentDrill() {
        selectExercise(_uiState.value.currentExerciseIndex)
    }

    fun toggleBoardFlip() {
        _uiState.update { it.copy(boardFlipped = !it.boardFlipped) }
    }

    fun onSquareTap(square: Square) {
        val state = _uiState.value
        if (state.drillSolvedCurrentAttempt) return

        val pos = state.currentPosition
        val selected = state.selectedSquare

        if (selected != null && square in state.legalTargets) {
            val uci = "${selected.toAlgebraic()}${square.toAlgebraic()}"
            val applied = ChessEngine.applyUci(pos, uci) ?: return
            val (nextPos, move) = applied
            val san = ChessEngine.formatSan(pos, move)
            val exercise = state.currentExercise
            val (updatedEx, isCorrect) = StarterDrills.gradeAttempt(exercise, move.toUci())

            val updatedList = state.exercises.map { if (it.id == updatedEx.id) updatedEx else it }
            _uiState.update {
                it.copy(
                    exercises = updatedList,
                    currentPosition = if (isCorrect) nextPos else pos,
                    selectedSquare = null,
                    legalTargets = emptySet(),
                    lastMove = if (isCorrect) (move.from to move.to) else null,
                    drillSolvedCurrentAttempt = isCorrect,
                    drillFeedbackKind = if (isCorrect) DrillFeedbackKind.CORRECT else DrillFeedbackKind.WRONG,
                    drillFeedbackText = if (isCorrect) {
                        "Correct · $san"
                    } else {
                        "Not $san — try another move"
                    }
                )
            }

            val uid = _uiState.value.firebaseStatus.authUid
            if (uid != null) {
                viewModelScope.launch {
                    bootstrap.saveExerciseProgress(uid, updatedEx)
                }
            }
            return
        }

        val tappedPiece = pos.pieceAt(square)
        if (tappedPiece != null && tappedPiece.color == pos.sideToMove) {
            val targets = ChessEngine.legalMovesFrom(pos, square).map { it.to }.toSet()
            _uiState.update {
                it.copy(
                    selectedSquare = square,
                    legalTargets = targets
                )
            }
        } else {
            _uiState.update {
                it.copy(selectedSquare = null, legalTargets = emptySet())
            }
        }
    }

    fun requestNextHint() {
        val state = _uiState.value
        val nextStage = (state.hintStage + 1).coerceAtMost(3)
        val (text, square) = StarterDrills.progressiveHint(state.currentExercise, nextStage)
        _uiState.update {
            it.copy(
                hintStage = nextStage,
                hintText = text,
                hintSquare = square
            )
        }
    }

    fun askDrillCoach() {
        val state = _uiState.value
        if (state.isAskingDrillCoach) return
        val exercise = state.currentExercise
        _uiState.update { it.copy(isAskingDrillCoach = true) }

        viewModelScope.launch {
            val result = coachRepo.askDrillCoach(
                exercise = exercise,
                hintStage = state.hintStage,
                solved = state.drillSolvedCurrentAttempt,
                userMode = state.inferenceMode,
                remoteConfig = state.remoteConfig
            )
            recordTelemetry(task = "Drill Coach (${exercise.theme})", result = result)
            _uiState.update {
                it.copy(
                    isAskingDrillCoach = false,
                    drillCoachResult = result,
                    onDeviceState = it.onDeviceState.copy(statusLabel = result.onDeviceStatus)
                )
            }
        }
    }

    fun requestDeepStudyPlan(game: SyncedGame) {
        val state = _uiState.value
        if (state.loadingStudyPlanGameId != null) return
        _uiState.update { it.copy(loadingStudyPlanGameId = game.id) }

        viewModelScope.launch {
            val result = coachRepo.generateDeepStudyPlan(
                game = game,
                remoteConfig = state.remoteConfig
            )
            recordTelemetry(task = "Deep Study Plan", result = result)
            _uiState.update {
                it.copy(
                    loadingStudyPlanGameId = null,
                    studyPlansByGameId = it.studyPlansByGameId + (game.id to result)
                )
            }
        }
    }

    fun setInferenceMode(mode: UserInferenceMode) {
        _uiState.update { it.copy(inferenceMode = mode) }
    }

    fun refreshOnDeviceStatus() {
        viewModelScope.launch {
            val status = coachRepo.checkOnDeviceStatus(_uiState.value.remoteConfig)
            _uiState.update { it.copy(onDeviceState = status) }
        }
    }

    fun warmUpOrDownloadGeminiNano() {
        viewModelScope.launch {
            coachRepo.warmUpOrDownloadOnDevice(_uiState.value.remoteConfig).collect { status ->
                _uiState.update { it.copy(onDeviceState = status) }
            }
        }
    }

    fun refreshRemoteConfig() {
        if (_uiState.value.isFetchingRemoteConfig) return
        _uiState.update { it.copy(isFetchingRemoteConfig = true) }
        viewModelScope.launch {
            val rc = bootstrap.fetchRemoteConfig()
            _uiState.update {
                it.copy(
                    remoteConfig = rc,
                    inferenceMode = UserInferenceMode.fromRemoteConfig(rc.hybridInferenceMode),
                    isFetchingRemoteConfig = false
                )
            }
        }
    }

    private fun recordTelemetry(task: String, result: HybridCoachResult) {
        val event = TelemetryEvent(
            id = UUID.randomUUID().toString(),
            timestampMs = System.currentTimeMillis(),
            task = task,
            origin = result.origin,
            modelLabel = result.modelLabel,
            latencyMs = result.latencyMs
        )
        var newOnDevice = 0
        var newCloud = 0
        _uiState.update { state ->
            newOnDevice = state.totalOnDeviceCalls + if (result.origin == InferenceOrigin.ON_DEVICE) 1 else 0
            newCloud = state.totalCloudCalls + if (result.origin == InferenceOrigin.IN_CLOUD) 1 else 0
            state.copy(
                telemetryEvents = (listOf(event) + state.telemetryEvents).take(20),
                totalOnDeviceCalls = newOnDevice,
                totalCloudCalls = newCloud
            )
        }
        val uid = _uiState.value.firebaseStatus.authUid
        if (uid != null && result.origin != InferenceOrigin.OFFLINE_GROUNDED) {
            viewModelScope.launch {
                bootstrap.saveTelemetrySummary(uid, newOnDevice, newCloud)
            }
        }
    }

    override fun onCleared() {
        bootstrap.detachListeners()
        super.onCleared()
    }
}
