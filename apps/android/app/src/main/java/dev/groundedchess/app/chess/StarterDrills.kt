package dev.groundedchess.app.chess

import dev.groundedchess.app.data.SyncedGame
import dev.groundedchess.app.data.TrainingExercise

object StarterDrills {
    private val INTERVAL_DAYS = listOf(1, 3, 7, 14, 30)
    private const val DAY_MS = 24L * 60L * 60L * 1000L
    private const val TEN_MIN_MS = 10L * 60L * 1000L

    /**
     * Exact 6 starter drills matching @grounded-chess/chess-core (packages/chess-core/src/training.ts).
     */
    val EXERCISES: List<TrainingExercise> = listOf(
        TrainingExercise(
            id = "starter-back-rank-mate",
            fen = "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1",
            sideToMove = "w",
            solutionUci = "e1e8",
            solutionSan = "Re8#",
            theme = "Back-Rank Mate",
            source = "starter",
            evalGainCp = 1000
        ),
        TrainingExercise(
            id = "starter-queen-mate-black",
            fen = "8/8/8/8/8/6k1/4q3/7K b - - 0 1",
            sideToMove = "b",
            solutionUci = "e2g2",
            solutionSan = "Qg2#",
            altSolutionsUci = listOf("e2e1", "e2f1", "e2h2"),
            theme = "Queen & King Checkmate",
            source = "starter",
            evalGainCp = 1000
        ),
        TrainingExercise(
            id = "starter-smothered-mate",
            fen = "6rk/6pp/8/6N1/8/8/5PPP/6K1 w - - 0 1",
            sideToMove = "w",
            solutionUci = "g5f7",
            solutionSan = "Nf7#",
            theme = "Smothered Mate",
            source = "starter",
            evalGainCp = 1000
        ),
        TrainingExercise(
            id = "starter-arabian-mate",
            fen = "7k/2R5/5N2/8/8/8/6PP/6K1 w - - 0 1",
            sideToMove = "w",
            solutionUci = "c7h7",
            solutionSan = "Rh7#",
            theme = "Arabian Mate",
            source = "starter",
            evalGainCp = 1000
        ),
        TrainingExercise(
            id = "starter-knight-fork",
            fen = "r3k2r/ppp2ppp/2n5/1N1q4/8/8/PPP2PPP/R2Q1RK1 w kq - 0 1",
            sideToMove = "w",
            solutionUci = "b5c7",
            solutionSan = "Nxc7+",
            theme = "Royal Knight Fork",
            source = "starter",
            evalGainCp = 750
        ),
        TrainingExercise(
            id = "starter-back-rank-black",
            fen = "3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1",
            sideToMove = "b",
            solutionUci = "d8d1",
            solutionSan = "Rd1#",
            theme = "Back-Rank Strike",
            source = "starter",
            evalGainCp = 1000
        )
    )

    /**
     * Three sample games, shown until the web app syncs reviewed games. They are
     * marked as samples and carry no accuracy or mistake count: those figures
     * come only from the web app's engine review, which these games have not
     * had on this device. The summaries state what happens on the board.
     */
    val SAMPLE_GAMES: List<SyncedGame> = listOf(
        SyncedGame(
            id = "sample-opera-game-1858",
            title = "The Opera Game (Morphy vs. Allies, 1858)",
            pgn = "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0",
            accuracyWhite = null,
            accuracyBlack = null,
            criticalCount = null,
            deepReviewSummary = "White develops quickly, pins on the d-file, and ends with a queen sacrifice (16. Qb8+) and mate on d8.",
            isSample = true
        ),
        SyncedGame(
            id = "sample-fried-liver-attack",
            title = "Fried Liver Attack (Italian Game)",
            pgn = "1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 d5 5. exd5 Nxd5 6. Nxf7 Kxf7 7. Qf3+ Ke6 8. Nc3 Nb4 9. Qe4 c6 10. a3 Na6 11. d4",
            accuracyWhite = null,
            accuracyBlack = null,
            criticalCount = null,
            deepReviewSummary = "After 5...Nxd5, White sacrifices a knight with 6. Nxf7 and chases Black's king into the centre.",
            isSample = true
        ),
        SyncedGame(
            id = "sample-qgd-elephant-trap",
            title = "Queen's Gambit Elephant Trap",
            pgn = "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Nbd7 5. cxd5 exd5 6. Nxd5 Nxd5 7. Bxd8 Bb4+ 8. Qd2 Bxd2+ 9. Kxd2 Kxd8",
            accuracyWhite = null,
            accuracyBlack = null,
            criticalCount = null,
            deepReviewSummary = "6. Nxd5 walks into the trap: after 6...Nxd5 7. Bxd8 Bb4+ Black wins back the queen and stays a piece up.",
            isSample = true
        )
    )

    fun progressiveHint(exercise: TrainingExercise, stage: Int): Pair<String, Square?> {
        val pos = ChessPosition.fromFen(exercise.fen)
        val fromSq = Square.fromAlgebraic(exercise.solutionUci.take(2))
        val piece = fromSq?.let { pos.pieceAt(it) }
        val pieceName = piece?.type?.displayName ?: "piece"
        return when (stage.coerceIn(1, 3)) {
            1 -> "Stage 1/3: Look for a ${exercise.theme} using your $pieceName." to null
            2 -> "Stage 2/3: Move the $pieceName on ${fromSq?.toAlgebraic() ?: "?"}." to fromSq
            else -> "Stage 3/3: Play ${exercise.solutionSan} (${exercise.solutionUci})." to fromSq
        }
    }

    fun gradeAttempt(
        exercise: TrainingExercise,
        playedUci: String,
        nowMs: Long = System.currentTimeMillis()
    ): Pair<TrainingExercise, Boolean> {
        val normalized = playedUci.trim().lowercase()
        val accepted = buildSet {
            add(exercise.solutionUci.trim().lowercase())
            exercise.altSolutionsUci.forEach { add(it.trim().lowercase()) }
        }
        val correct = normalized in accepted ||
            (normalized.length == 4 && accepted.any { it.startsWith(normalized) })

        val updated = if (correct) {
            val nextIdx = (exercise.intervalIndex + 1).coerceAtMost(INTERVAL_DAYS.lastIndex)
            val days = INTERVAL_DAYS[exercise.intervalIndex.coerceIn(0, INTERVAL_DAYS.lastIndex)]
            exercise.copy(
                dueAt = nowMs + days * DAY_MS,
                intervalIndex = nextIdx,
                attempts = exercise.attempts + 1,
                solved = exercise.solved + 1,
                lastResult = "correct",
                updatedAt = nowMs
            )
        } else {
            exercise.copy(
                dueAt = nowMs + TEN_MIN_MS,
                intervalIndex = 0,
                attempts = exercise.attempts + 1,
                lastResult = "wrong",
                updatedAt = nowMs
            )
        }
        return updated to correct
    }
}
