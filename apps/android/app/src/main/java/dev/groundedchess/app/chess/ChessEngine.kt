package dev.groundedchess.app.chess

enum class PieceColor {
    WHITE, BLACK;

    fun opposite(): PieceColor = if (this == WHITE) BLACK else WHITE
    fun toFenChar(): String = if (this == WHITE) "w" else "b"
}

enum class PieceType(val symbol: Char, val displayName: String, val value: Int) {
    PAWN('P', "Pawn", 1),
    KNIGHT('N', "Knight", 3),
    BISHOP('B', "Bishop", 3),
    ROOK('R', "Rook", 5),
    QUEEN('Q', "Queen", 9),
    KING('K', "King", 0)
}

data class ChessPiece(val color: PieceColor, val type: PieceType) {
    fun toFenChar(): Char {
        val c = type.symbol
        return if (color == PieceColor.WHITE) c.uppercaseChar() else c.lowercaseChar()
    }

    fun toUnicodeGlyph(): String = when (color) {
        PieceColor.WHITE -> when (type) {
            PieceType.KING -> "\u2654"
            PieceType.QUEEN -> "\u2655"
            PieceType.ROOK -> "\u2656"
            PieceType.BISHOP -> "\u2657"
            PieceType.KNIGHT -> "\u2658"
            PieceType.PAWN -> "\u2659"
        }
        PieceColor.BLACK -> when (type) {
            PieceType.KING -> "\u265A"
            PieceType.QUEEN -> "\u265B"
            PieceType.ROOK -> "\u265C"
            PieceType.BISHOP -> "\u265D"
            PieceType.KNIGHT -> "\u265E"
            PieceType.PAWN -> "\u265F"
        }
    }

    companion object {
        fun fromFenChar(c: Char): ChessPiece? {
            val color = if (c.isUpperCase()) PieceColor.WHITE else PieceColor.BLACK
            val type = when (c.uppercaseChar()) {
                'P' -> PieceType.PAWN
                'N' -> PieceType.KNIGHT
                'B' -> PieceType.BISHOP
                'R' -> PieceType.ROOK
                'Q' -> PieceType.QUEEN
                'K' -> PieceType.KING
                else -> return null
            }
            return ChessPiece(color, type)
        }
    }
}

data class Square(val row: Int, val col: Int) {
    // row 0 = rank 8, row 7 = rank 1; col 0 = file a, col 7 = file h
    fun toAlgebraic(): String {
        val file = ('a'.code + col).toChar()
        val rank = (8 - row).toString()
        return "$file$rank"
    }

    companion object {
        fun fromAlgebraic(sq: String): Square? {
            if (sq.length != 2) return null
            val col = sq[0] - 'a'
            val rank = sq[1] - '0'
            val row = 8 - rank
            if (row !in 0..7 || col !in 0..7) return null
            return Square(row, col)
        }
    }
}

data class ChessMove(
    val from: Square,
    val to: Square,
    val piece: ChessPiece,
    val captured: ChessPiece? = null,
    val promotion: PieceType? = null,
    val isCastleKingside: Boolean = false,
    val isCastleQueenside: Boolean = false,
    val isEnPassant: Boolean = false
) {
    fun toUci(): String {
        val promo = when (promotion) {
            PieceType.QUEEN -> "q"
            PieceType.ROOK -> "r"
            PieceType.BISHOP -> "b"
            PieceType.KNIGHT -> "n"
            else -> ""
        }
        return "${from.toAlgebraic()}${to.toAlgebraic()}$promo"
    }
}

data class ChessPosition(
    val board: List<List<ChessPiece?>>,
    val sideToMove: PieceColor,
    val castlingRights: String,
    val enPassant: Square?,
    val halfmoveClock: Int,
    val fullmoveNumber: Int
) {
    fun pieceAt(row: Int, col: Int): ChessPiece? =
        if (row in 0..7 && col in 0..7) board[row][col] else null

    fun pieceAt(sq: Square): ChessPiece? = pieceAt(sq.row, sq.col)

    fun toFen(): String {
        val ranks = (0..7).joinToString("/") { r ->
            buildString {
                var empty = 0
                for (c in 0..7) {
                    val p = board[r][c]
                    if (p == null) {
                        empty++
                    } else {
                        if (empty > 0) {
                            append(empty)
                            empty = 0
                        }
                        append(p.toFenChar())
                    }
                }
                if (empty > 0) append(empty)
            }
        }
        val ep = enPassant?.toAlgebraic() ?: "-"
        val castling = castlingRights.ifEmpty { "-" }
        return "$ranks ${sideToMove.toFenChar()} $castling $ep $halfmoveClock $fullmoveNumber"
    }

    fun materialBalanceWhite(): Int {
        var score = 0
        for (r in 0..7) {
            for (c in 0..7) {
                val p = board[r][c] ?: continue
                score += if (p.color == PieceColor.WHITE) p.type.value else -p.type.value
            }
        }
        return score
    }

    companion object {
        const val START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

        fun fromFen(fen: String): ChessPosition {
            val parts = fen.trim().split(Regex("\\s+"))
            val rows = parts.getOrNull(0)?.split("/") ?: emptyList()
            val grid = MutableList(8) { MutableList<ChessPiece?>(8) { null } }
            for (r in 0 until minOf(8, rows.size)) {
                var c = 0
                for (ch in rows[r]) {
                    if (c >= 8) break
                    if (ch.isDigit()) {
                        c += ch - '0'
                    } else {
                        grid[r][c] = ChessPiece.fromFenChar(ch)
                        c++
                    }
                }
            }
            val side = if (parts.getOrNull(1) == "b") PieceColor.BLACK else PieceColor.WHITE
            val castling = parts.getOrNull(2)?.takeIf { it != "-" } ?: ""
            val ep = parts.getOrNull(3)?.takeIf { it != "-" }?.let { Square.fromAlgebraic(it) }
            val halfmove = parts.getOrNull(4)?.toIntOrNull() ?: 0
            val fullmove = parts.getOrNull(5)?.toIntOrNull() ?: 1
            return ChessPosition(
                board = grid.map { it.toList() },
                sideToMove = side,
                castlingRights = castling,
                enPassant = ep,
                halfmoveClock = halfmove,
                fullmoveNumber = fullmove
            )
        }
    }
}

object ChessEngine {

    fun legalMoves(position: ChessPosition): List<ChessMove> {
        val pseudo = generatePseudoLegalMoves(position)
        return pseudo.filter { move ->
            val next = applyMoveUnchecked(position, move)
            !isKingInCheck(next, position.sideToMove)
        }
    }

    fun legalMovesFrom(position: ChessPosition, from: Square): List<ChessMove> =
        legalMoves(position).filter { it.from == from }

    fun applyUci(position: ChessPosition, uci: String): Pair<ChessPosition, ChessMove>? {
        val normalized = uci.trim().lowercase()
        val legal = legalMoves(position)
        val matched = legal.firstOrNull { it.toUci() == normalized }
            ?: if (normalized.length == 4) {
                legal.firstOrNull {
                    it.from.toAlgebraic() + it.to.toAlgebraic() == normalized &&
                        (it.promotion == null || it.promotion == PieceType.QUEEN)
                }
            } else {
                null
            }
        return matched?.let { applyMoveUnchecked(position, it) to it }
    }

    fun isKingInCheck(position: ChessPosition, color: PieceColor): Boolean {
        val kingSq = findKing(position, color) ?: return false
        return isSquareAttacked(position, kingSq, color.opposite())
    }

    fun isCheckmate(position: ChessPosition): Boolean =
        isKingInCheck(position, position.sideToMove) && legalMoves(position).isEmpty()

    fun isStalemate(position: ChessPosition): Boolean =
        !isKingInCheck(position, position.sideToMove) && legalMoves(position).isEmpty()

    fun formatSan(position: ChessPosition, move: ChessMove): String {
        val after = applyMoveUnchecked(position, move)
        val suffix = when {
            isCheckmate(after) -> "#"
            isKingInCheck(after, after.sideToMove) -> "+"
            else -> ""
        }
        if (move.isCastleKingside) return "O-O$suffix"
        if (move.isCastleQueenside) return "O-O-O$suffix"

        val sb = StringBuilder()
        val isCapture = move.captured != null || move.isEnPassant
        if (move.piece.type == PieceType.PAWN) {
            if (isCapture) {
                sb.append(('a'.code + move.from.col).toChar())
                sb.append('x')
            }
            sb.append(move.to.toAlgebraic())
            if (move.promotion != null) {
                sb.append('=')
                sb.append(move.promotion.symbol)
            }
        } else {
            sb.append(move.piece.type.symbol)
            val others = legalMoves(position).filter {
                it != move && it.piece.type == move.piece.type && it.to == move.to
            }
            if (others.isNotEmpty()) {
                val sameFile = others.any { it.from.col == move.from.col }
                val sameRank = others.any { it.from.row == move.from.row }
                if (!sameFile) {
                    sb.append(('a'.code + move.from.col).toChar())
                } else if (!sameRank) {
                    sb.append(8 - move.from.row)
                } else {
                    sb.append(move.from.toAlgebraic())
                }
            }
            if (isCapture) sb.append('x')
            sb.append(move.to.toAlgebraic())
        }
        sb.append(suffix)
        return sb.toString()
    }

    /**
     * Deterministic grounded chess facts derived strictly from rules & position state,
     * preventing LLM move hallucinations.
     */
    fun extractGroundedFacts(fen: String, solutionUci: String): List<String> {
        val pos = ChessPosition.fromFen(fen)
        val applied = applyUci(pos, solutionUci) ?: return listOf(
            "Side to move: ${if (pos.sideToMove == PieceColor.WHITE) "White" else "Black"}",
            "Verified solution UCI: $solutionUci"
        )
        val (nextPos, move) = applied
        val san = formatSan(pos, move)
        val facts = mutableListOf<String>()
        val sideLabel = if (pos.sideToMove == PieceColor.WHITE) "White" else "Black"
        facts += "Side to move: $sideLabel"
        facts += "Verified best move: $san (${move.toUci()}), moving ${move.piece.type.displayName} from ${move.from.toAlgebraic()} to ${move.to.toAlgebraic()}."
        if (move.isCastleKingside) facts += "Move castles kingside to safeguard the king and activate the rook."
        if (move.isCastleQueenside) facts += "Move castles queenside to centralize the rook."
        if (move.captured != null) {
            facts += "Captures enemy ${move.captured.type.displayName.lowercase()} on ${move.to.toAlgebraic()}."
        } else if (move.isEnPassant) {
            facts += "Captures enemy pawn en passant."
        }
        if (move.promotion != null) {
            facts += "Promotes pawn to ${move.promotion.displayName.lowercase()} on ${move.to.toAlgebraic()}."
        }
        when {
            isCheckmate(nextPos) -> facts += "Delivers immediate checkmate — opponent has zero legal replies."
            isKingInCheck(nextPos, nextPos.sideToMove) -> {
                val replyCount = legalMoves(nextPos).size
                facts += "Gives check, restricting opponent to $replyCount legal ${if (replyCount == 1) "reply" else "replies"}."
            }
        }
        val matBefore = pos.materialBalanceWhite()
        val matAfter = nextPos.materialBalanceWhite()
        val sign = if (matAfter > 0) "+" else ""
        facts += "Material balance after move (White perspective): $sign$matAfter (change ${matAfter - matBefore})."
        return facts
    }

    private fun findKing(position: ChessPosition, color: PieceColor): Square? {
        for (r in 0..7) {
            for (c in 0..7) {
                val p = position.board[r][c]
                if (p != null && p.color == color && p.type == PieceType.KING) {
                    return Square(r, c)
                }
            }
        }
        return null
    }

    fun isSquareAttacked(position: ChessPosition, target: Square, byColor: PieceColor): Boolean {
        // Pawn attacks
        val pawnRow = if (byColor == PieceColor.WHITE) target.row + 1 else target.row - 1
        if (pawnRow in 0..7) {
            for (dc in listOf(-1, 1)) {
                val pc = target.col + dc
                val p = position.pieceAt(pawnRow, pc)
                if (p != null && p.color == byColor && p.type == PieceType.PAWN) return true
            }
        }
        // Knight attacks
        val knightDeltas = listOf(
            -2 to -1, -2 to 1, -1 to -2, -1 to 2,
            1 to -2, 1 to 2, 2 to -1, 2 to 1
        )
        for ((dr, dc) in knightDeltas) {
            val p = position.pieceAt(target.row + dr, target.col + dc)
            if (p != null && p.color == byColor && p.type == PieceType.KNIGHT) return true
        }
        // King attacks
        for (dr in -1..1) {
            for (dc in -1..1) {
                if (dr == 0 && dc == 0) continue
                val p = position.pieceAt(target.row + dr, target.col + dc)
                if (p != null && p.color == byColor && p.type == PieceType.KING) return true
            }
        }
        // Orthogonal sliders (Rook / Queen)
        val ortho = listOf(-1 to 0, 1 to 0, 0 to -1, 0 to 1)
        for ((dr, dc) in ortho) {
            var r = target.row + dr
            var c = target.col + dc
            while (r in 0..7 && c in 0..7) {
                val p = position.board[r][c]
                if (p != null) {
                    if (p.color == byColor && (p.type == PieceType.ROOK || p.type == PieceType.QUEEN)) {
                        return true
                    }
                    break
                }
                r += dr
                c += dc
            }
        }
        // Diagonal sliders (Bishop / Queen)
        val diag = listOf(-1 to -1, -1 to 1, 1 to -1, 1 to 1)
        for ((dr, dc) in diag) {
            var r = target.row + dr
            var c = target.col + dc
            while (r in 0..7 && c in 0..7) {
                val p = position.board[r][c]
                if (p != null) {
                    if (p.color == byColor && (p.type == PieceType.BISHOP || p.type == PieceType.QUEEN)) {
                        return true
                    }
                    break
                }
                r += dr
                c += dc
            }
        }
        return false
    }

    private fun generatePseudoLegalMoves(position: ChessPosition): List<ChessMove> {
        val moves = mutableListOf<ChessMove>()
        val side = position.sideToMove
        for (r in 0..7) {
            for (c in 0..7) {
                val piece = position.board[r][c] ?: continue
                if (piece.color != side) continue
                val from = Square(r, c)
                when (piece.type) {
                    PieceType.PAWN -> addPawnMoves(position, from, piece, moves)
                    PieceType.KNIGHT -> addJumpMoves(position, from, piece, KNIGHT_DELTAS, moves)
                    PieceType.BISHOP -> addSlideMoves(position, from, piece, DIAG_DELTAS, moves)
                    PieceType.ROOK -> addSlideMoves(position, from, piece, ORTHO_DELTAS, moves)
                    PieceType.QUEEN -> {
                        addSlideMoves(position, from, piece, ORTHO_DELTAS, moves)
                        addSlideMoves(position, from, piece, DIAG_DELTAS, moves)
                    }
                    PieceType.KING -> addKingMoves(position, from, piece, moves)
                }
            }
        }
        return moves
    }

    private fun addPawnMoves(
        position: ChessPosition,
        from: Square,
        piece: ChessPiece,
        out: MutableList<ChessMove>
    ) {
        val dir = if (piece.color == PieceColor.WHITE) -1 else 1
        val startRow = if (piece.color == PieceColor.WHITE) 6 else 1
        val promoRow = if (piece.color == PieceColor.WHITE) 0 else 7

        val oneStepRow = from.row + dir
        if (oneStepRow in 0..7 && position.board[oneStepRow][from.col] == null) {
            addPawnStep(from, Square(oneStepRow, from.col), piece, null, promoRow, out)
            val twoStepRow = from.row + 2 * dir
            if (from.row == startRow && position.board[twoStepRow][from.col] == null) {
                out += ChessMove(from, Square(twoStepRow, from.col), piece)
            }
        }
        for (dc in listOf(-1, 1)) {
            val nc = from.col + dc
            if (oneStepRow !in 0..7 || nc !in 0..7) continue
            val target = position.board[oneStepRow][nc]
            if (target != null && target.color != piece.color) {
                addPawnStep(from, Square(oneStepRow, nc), piece, target, promoRow, out)
            } else if (position.enPassant == Square(oneStepRow, nc)) {
                val epCaptured = position.board[from.row][nc]
                if (epCaptured != null && epCaptured.color != piece.color) {
                    out += ChessMove(
                        from = from,
                        to = Square(oneStepRow, nc),
                        piece = piece,
                        captured = epCaptured,
                        isEnPassant = true
                    )
                }
            }
        }
    }

    private fun addPawnStep(
        from: Square,
        to: Square,
        piece: ChessPiece,
        captured: ChessPiece?,
        promoRow: Int,
        out: MutableList<ChessMove>
    ) {
        if (to.row == promoRow) {
            for (promo in listOf(PieceType.QUEEN, PieceType.ROOK, PieceType.BISHOP, PieceType.KNIGHT)) {
                out += ChessMove(from, to, piece, captured, promotion = promo)
            }
        } else {
            out += ChessMove(from, to, piece, captured)
        }
    }

    private fun addJumpMoves(
        position: ChessPosition,
        from: Square,
        piece: ChessPiece,
        deltas: List<Pair<Int, Int>>,
        out: MutableList<ChessMove>
    ) {
        for ((dr, dc) in deltas) {
            val nr = from.row + dr
            val nc = from.col + dc
            if (nr !in 0..7 || nc !in 0..7) continue
            val target = position.board[nr][nc]
            if (target == null || target.color != piece.color) {
                out += ChessMove(from, Square(nr, nc), piece, target)
            }
        }
    }

    private fun addSlideMoves(
        position: ChessPosition,
        from: Square,
        piece: ChessPiece,
        deltas: List<Pair<Int, Int>>,
        out: MutableList<ChessMove>
    ) {
        for ((dr, dc) in deltas) {
            var nr = from.row + dr
            var nc = from.col + dc
            while (nr in 0..7 && nc in 0..7) {
                val target = position.board[nr][nc]
                if (target == null) {
                    out += ChessMove(from, Square(nr, nc), piece)
                } else {
                    if (target.color != piece.color) {
                        out += ChessMove(from, Square(nr, nc), piece, target)
                    }
                    break
                }
                nr += dr
                nc += dc
            }
        }
    }

    private fun addKingMoves(
        position: ChessPosition,
        from: Square,
        piece: ChessPiece,
        out: MutableList<ChessMove>
    ) {
        addJumpMoves(position, from, piece, KING_DELTAS, out)
        val enemy = piece.color.opposite()
        if (isSquareAttacked(position, from, enemy)) return

        val homeRow = if (piece.color == PieceColor.WHITE) 7 else 0
        if (from.row != homeRow || from.col != 4) return

        val kFlag = if (piece.color == PieceColor.WHITE) 'K' else 'k'
        val qFlag = if (piece.color == PieceColor.WHITE) 'Q' else 'q'

        if (position.castlingRights.contains(kFlag) &&
            position.board[homeRow][5] == null &&
            position.board[homeRow][6] == null &&
            !isSquareAttacked(position, Square(homeRow, 5), enemy) &&
            !isSquareAttacked(position, Square(homeRow, 6), enemy)
        ) {
            out += ChessMove(from, Square(homeRow, 6), piece, isCastleKingside = true)
        }
        if (position.castlingRights.contains(qFlag) &&
            position.board[homeRow][3] == null &&
            position.board[homeRow][2] == null &&
            position.board[homeRow][1] == null &&
            !isSquareAttacked(position, Square(homeRow, 3), enemy) &&
            !isSquareAttacked(position, Square(homeRow, 2), enemy)
        ) {
            out += ChessMove(from, Square(homeRow, 2), piece, isCastleQueenside = true)
        }
    }

    private fun applyMoveUnchecked(position: ChessPosition, move: ChessMove): ChessPosition {
        val grid = position.board.map { it.toMutableList() }.toMutableList()
        grid[move.from.row][move.from.col] = null
        val placedPiece = if (move.promotion != null) {
            ChessPiece(move.piece.color, move.promotion)
        } else {
            move.piece
        }
        grid[move.to.row][move.to.col] = placedPiece

        if (move.isEnPassant) {
            grid[move.from.row][move.to.col] = null
        }
        if (move.isCastleKingside) {
            val row = move.from.row
            grid[row][5] = grid[row][7]
            grid[row][7] = null
        }
        if (move.isCastleQueenside) {
            val row = move.from.row
            grid[row][3] = grid[row][0]
            grid[row][0] = null
        }

        var castling = position.castlingRights
        if (move.piece.type == PieceType.KING) {
            castling = if (move.piece.color == PieceColor.WHITE) {
                castling.replace("K", "").replace("Q", "")
            } else {
                castling.replace("k", "").replace("q", "")
            }
        }
        fun stripRook(sq: Square) {
            when (sq) {
                Square(7, 7) -> castling = castling.replace("K", "")
                Square(7, 0) -> castling = castling.replace("Q", "")
                Square(0, 7) -> castling = castling.replace("k", "")
                Square(0, 0) -> castling = castling.replace("q", "")
            }
        }
        stripRook(move.from)
        stripRook(move.to)

        val newEp = if (move.piece.type == PieceType.PAWN && kotlin.math.abs(move.to.row - move.from.row) == 2) {
            Square((move.from.row + move.to.row) / 2, move.from.col)
        } else {
            null
        }
        val newHalf = if (move.piece.type == PieceType.PAWN || move.captured != null) 0 else position.halfmoveClock + 1
        val newFull = if (position.sideToMove == PieceColor.BLACK) position.fullmoveNumber + 1 else position.fullmoveNumber

        return ChessPosition(
            board = grid.map { it.toList() },
            sideToMove = position.sideToMove.opposite(),
            castlingRights = castling,
            enPassant = newEp,
            halfmoveClock = newHalf,
            fullmoveNumber = newFull
        )
    }

    private val KNIGHT_DELTAS = listOf(
        -2 to -1, -2 to 1, -1 to -2, -1 to 2,
        1 to -2, 1 to 2, 2 to -1, 2 to 1
    )
    private val ORTHO_DELTAS = listOf(-1 to 0, 1 to 0, 0 to -1, 0 to 1)
    private val DIAG_DELTAS = listOf(-1 to -1, -1 to 1, 1 to -1, 1 to 1)
    private val KING_DELTAS = listOf(
        -1 to -1, -1 to 0, -1 to 1,
        0 to -1, 0 to 1,
        1 to -1, 1 to 0, 1 to 1
    )
}
