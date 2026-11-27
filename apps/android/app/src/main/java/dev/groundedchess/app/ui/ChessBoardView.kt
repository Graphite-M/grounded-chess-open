package dev.groundedchess.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.groundedchess.app.chess.ChessPiece
import dev.groundedchess.app.chess.ChessPosition
import dev.groundedchess.app.chess.PieceColor
import dev.groundedchess.app.chess.PieceType
import dev.groundedchess.app.chess.Square
import dev.groundedchess.app.theme.GroundedPalette

@Composable
fun ChessBoardView(
    position: ChessPosition,
    selectedSquare: Square?,
    legalTargets: Set<Square>,
    lastMove: Pair<Square, Square>?,
    hintSquare: Square?,
    flipped: Boolean,
    onSquareTap: (Square) -> Unit,
    modifier: Modifier = Modifier
) {
    val rowRange = if (flipped) (7 downTo 0).toList() else (0..7).toList()
    val colRange = if (flipped) (7 downTo 0).toList() else (0..7).toList()

    Column(
        modifier = modifier
            .fillMaxWidth()
            .aspectRatio(1f)
            .clip(RoundedCornerShape(10.dp))
            .border(1.5.dp, GroundedPalette.Border, RoundedCornerShape(10.dp))
    ) {
        rowRange.forEachIndexed { displayRowIdx, boardRow ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
            ) {
                colRange.forEachIndexed { displayColIdx, boardCol ->
                    val sq = Square(boardRow, boardCol)
                    val isLight = (boardRow + boardCol) % 2 == 0
                    val isSelected = selectedSquare == sq
                    val isHint = hintSquare == sq
                    val isLastMove = lastMove?.first == sq || lastMove?.second == sq
                    val isLegalTarget = sq in legalTargets
                    val piece = position.pieceAt(sq)

                    val bgColor = when {
                        isSelected -> GroundedPalette.BoardSelected
                        isHint -> GroundedPalette.BoardHint.copy(alpha = 0.72f)
                        isLastMove -> if (isLight) GroundedPalette.BoardLastMove else Color(0xFF7B9B8E)
                        isLight -> GroundedPalette.BoardLight
                        else -> GroundedPalette.BoardDark
                    }
                    val coordColor = if (isLight) GroundedPalette.InkSecondary else Color(0xFFF3F6F7)

                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxSize()
                            .background(bgColor)
                            .clickable { onSquareTap(sq) }
                    ) {
                        // Rank label along left edge
                        if (displayColIdx == 0) {
                            Text(
                                text = (8 - boardRow).toString(),
                                color = coordColor,
                                fontSize = 9.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .align(Alignment.TopStart)
                                    .padding(start = 2.dp, top = 1.dp)
                            )
                        }
                        // File label along bottom edge
                        if (displayRowIdx == 7) {
                            Text(
                                text = ('a'.code + boardCol).toChar().toString(),
                                color = coordColor,
                                fontSize = 9.sp,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .align(Alignment.BottomEnd)
                                    .padding(end = 2.dp, bottom = 1.dp)
                            )
                        }

                        // Legal move indicator
                        if (isLegalTarget) {
                            if (piece == null) {
                                Box(
                                    modifier = Modifier
                                        .size(11.dp)
                                        .align(Alignment.Center)
                                        .clip(CircleShape)
                                        .background(GroundedPalette.Ink.copy(alpha = 0.28f))
                                )
                            } else {
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .padding(3.dp)
                                        .border(
                                            width = 3.dp,
                                            color = GroundedPalette.Accent.copy(alpha = 0.85f),
                                            shape = CircleShape
                                        )
                                )
                            }
                        }

                        // Chess piece glyph (filled silhouettes for both colors for crisp legibility)
                        if (piece != null) {
                            ChessPieceGlyph(
                                piece = piece,
                                modifier = Modifier.align(Alignment.Center)
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ChessPieceGlyph(
    piece: ChessPiece,
    modifier: Modifier = Modifier
) {
    // Use solid Unicode chess glyphs for both sides, differentiating White with ivory fill + ink outline shadow
    // and Black with deep slate-obsidian fill + crisp light halo.
    val solidGlyph = when (piece.type) {
        PieceType.KING -> "\u265A"
        PieceType.QUEEN -> "\u265B"
        PieceType.ROOK -> "\u265C"
        PieceType.BISHOP -> "\u265D"
        PieceType.KNIGHT -> "\u265E"
        PieceType.PAWN -> "\u265F"
    }
    val isWhite = piece.color == PieceColor.WHITE
    val fillColor = if (isWhite) Color(0xFFFCFDFD) else Color(0xFF1A2733)
    val shadowColor = if (isWhite) Color(0xFF1A2733) else Color(0x99F3F6F7)

    Box(modifier = modifier, contentAlignment = Alignment.Center) {
        if (isWhite) {
            // Subtle dark outline ring via hollow piece symbol behind white silhouette for high contrast
            Text(
                text = piece.toUnicodeGlyph(),
                style = TextStyle(
                    color = Color(0xFF1B2A38),
                    fontSize = 31.sp,
                    textAlign = TextAlign.Center
                )
            )
        }
        Text(
            text = solidGlyph,
            style = TextStyle(
                color = fillColor,
                fontSize = 30.sp,
                textAlign = TextAlign.Center,
                shadow = Shadow(
                    color = shadowColor,
                    offset = Offset(0f, 1.2f),
                    blurRadius = if (isWhite) 3.5f else 1.5f
                )
            )
        )
    }
}
