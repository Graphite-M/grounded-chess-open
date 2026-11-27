package dev.groundedchess.app.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Lightbulb
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.groundedchess.app.chess.Square
import dev.groundedchess.app.theme.GroundedPalette

@Composable
fun DrillsScreen(
    state: MainUiState,
    onSquareTap: (Square) -> Unit,
    onHintClick: () -> Unit,
    onAskCoachClick: () -> Unit,
    onResetClick: () -> Unit,
    onFlipClick: () -> Unit,
    onPrevClick: () -> Unit,
    onNextClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val exercise = state.currentExercise
    val sideLabel = if (exercise.sideToMove == "w") "White to move" else "Black to move"

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // Header strip with navigation and due count
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = exercise.theme,
                    style = MaterialTheme.typography.titleLarge,
                    color = GroundedPalette.Ink
                )
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(onClick = onPrevClick, modifier = Modifier.size(36.dp)) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = "Previous drill",
                        tint = GroundedPalette.Ink
                    )
                }
                Text(
                    text = "${state.currentExerciseIndex + 1}/${state.exercises.size}",
                    style = MaterialTheme.typography.labelMedium,
                    color = GroundedPalette.InkSecondary,
                    fontWeight = FontWeight.SemiBold
                )
                IconButton(onClick = onNextClick, modifier = Modifier.size(36.dp)) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                        contentDescription = "Next drill",
                        tint = GroundedPalette.Ink
                    )
                }
            }
        }

        // Compact metadata pills
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            StatusPill(
                label = sideLabel,
                containerColor = GroundedPalette.Surface,
                contentColor = GroundedPalette.Ink
            )
            StatusPill(
                label = "Due ${state.dueCount}",
                containerColor = GroundedPalette.AccentContainer,
                contentColor = GroundedPalette.Accent
            )
            StatusPill(
                label = if (exercise.source == "game_mistake") "Synced Mistake" else "Starter",
                containerColor = GroundedPalette.OnDeviceContainer,
                contentColor = GroundedPalette.OnDeviceGreen
            )
            Spacer(modifier = Modifier.weight(1f))
            IconButton(onClick = onFlipClick, modifier = Modifier.size(32.dp)) {
                Icon(
                    imageVector = Icons.Filled.SwapVert,
                    contentDescription = "Flip board",
                    tint = GroundedPalette.InkSecondary
                )
            }
        }

        // Interactive 8x8 Chessboard
        ChessBoardView(
            position = state.currentPosition,
            selectedSquare = state.selectedSquare,
            legalTargets = state.legalTargets,
            lastMove = state.lastMove,
            hintSquare = state.hintSquare,
            flipped = state.boardFlipped,
            onSquareTap = onSquareTap
        )

        // Move feedback banner
        if (state.drillFeedbackKind != DrillFeedbackKind.NONE && state.drillFeedbackText != null) {
            val isCorrect = state.drillFeedbackKind == DrillFeedbackKind.CORRECT
            Card(
                colors = CardDefaults.cardColors(
                    containerColor = if (isCorrect) GroundedPalette.OnDeviceContainer else GroundedPalette.DangerContainer
                ),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = state.drillFeedbackText,
                        style = MaterialTheme.typography.titleSmall,
                        color = if (isCorrect) GroundedPalette.OnDeviceGreen else GroundedPalette.Danger
                    )
                    if (isCorrect) {
                        OutlinedButton(
                            onClick = onNextClick,
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                            border = BorderStroke(1.dp, GroundedPalette.OnDeviceGreen)
                        ) {
                            Text(
                                text = "Next Drill",
                                style = MaterialTheme.typography.labelMedium,
                                color = GroundedPalette.OnDeviceGreen
                            )
                        }
                    }
                }
            }
        }

        // Progressive Hint Banner
        if (state.hintText != null) {
            Card(
                colors = CardDefaults.cardColors(containerColor = GroundedPalette.AccentContainer),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = state.hintText,
                    style = MaterialTheme.typography.bodyMedium,
                    color = GroundedPalette.Ink,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)
                )
            }
        }

        // Primary Action Row
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedButton(
                onClick = onHintClick,
                modifier = Modifier.weight(1f),
                border = BorderStroke(1.dp, GroundedPalette.Border),
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp)
            ) {
                Icon(
                    imageVector = Icons.Filled.Lightbulb,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = GroundedPalette.Accent
                )
                Spacer(modifier = Modifier.size(6.dp))
                Text(
                    text = "Hint (${state.hintStage}/3)",
                    style = MaterialTheme.typography.labelMedium,
                    color = GroundedPalette.Ink
                )
            }

            Button(
                onClick = onAskCoachClick,
                enabled = !state.isAskingDrillCoach,
                modifier = Modifier.weight(1.45f),
                colors = ButtonDefaults.buttonColors(
                    containerColor = GroundedPalette.OnDeviceGreen,
                    contentColor = Color.White
                ),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp)
            ) {
                if (state.isAskingDrillCoach) {
                    CircularProgressIndicator(
                        color = Color.White,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(16.dp)
                    )
                } else {
                    Icon(
                        imageVector = Icons.Filled.AutoAwesome,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp)
                    )
                }
                Spacer(modifier = Modifier.size(6.dp))
                Text(
                    text = "Ask Hybrid Coach",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold
                )
            }

            OutlinedButton(
                onClick = onResetClick,
                border = BorderStroke(1.dp, GroundedPalette.Border),
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp)
            ) {
                Icon(
                    imageVector = Icons.Filled.Refresh,
                    contentDescription = "Reset drill",
                    modifier = Modifier.size(18.dp),
                    tint = GroundedPalette.InkSecondary
                )
            }
        }

        // Hybrid Coach Response Card
        val coachResult = state.drillCoachResult
        if (coachResult != null) {
            Card(
                colors = CardDefaults.cardColors(containerColor = GroundedPalette.Surface),
                border = BorderStroke(1.dp, GroundedPalette.Border),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    InferenceOriginBadge(
                        origin = coachResult.origin,
                        modelLabel = coachResult.modelLabel,
                        latencyMs = coachResult.latencyMs,
                        movesChecked = coachResult.movesChecked
                    )
                    Text(
                        text = coachResult.text,
                        style = MaterialTheme.typography.bodyMedium,
                        color = GroundedPalette.Ink
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(GroundedPalette.SurfaceMuted, RoundedCornerShape(6.dp))
                            .padding(horizontal = 8.dp, vertical = 5.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "AICore: ${coachResult.onDeviceStatus}",
                            style = MaterialTheme.typography.labelSmall,
                            color = GroundedPalette.InkSecondary
                        )
                        Text(
                            text = state.inferenceMode.label,
                            style = MaterialTheme.typography.labelSmall,
                            color = GroundedPalette.InkSecondary
                        )
                    }
                    if (!coachResult.fallbackNote.isNullOrBlank()) {
                        Text(
                            text = coachResult.fallbackNote,
                            style = MaterialTheme.typography.bodySmall,
                            color = GroundedPalette.Accent
                        )
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(8.dp))
    }
}
