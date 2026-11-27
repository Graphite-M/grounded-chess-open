package dev.groundedchess.app.ui

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudQueue
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.groundedchess.app.data.HybridCoachResult
import dev.groundedchess.app.data.SyncedGame
import dev.groundedchess.app.theme.GroundedPalette

@Composable
fun GamesScreen(
    state: MainUiState,
    onRequestStudyPlan: (SyncedGame) -> Unit,
    modifier: Modifier = Modifier
) {
    LazyColumn(
        modifier = modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Synced Reviews",
                    style = MaterialTheme.typography.titleLarge,
                    color = GroundedPalette.Ink
                )
                StatusPill(
                    label = if (state.gamesSyncedFromCloud) "Firestore Live" else "Starter Reviews",
                    containerColor = if (state.gamesSyncedFromCloud) GroundedPalette.OnDeviceContainer else GroundedPalette.SurfaceMuted,
                    contentColor = if (state.gamesSyncedFromCloud) GroundedPalette.OnDeviceGreen else GroundedPalette.InkSecondary
                )
            }
        }

        items(state.games, key = { it.id }) { game ->
            GameReviewCard(
                game = game,
                deepModelName = state.remoteConfig.cloudDeepReviewModel,
                isLoadingPlan = state.loadingStudyPlanGameId == game.id,
                studyPlan = state.studyPlansByGameId[game.id],
                onRequestStudyPlan = { onRequestStudyPlan(game) }
            )
        }

        item { Spacer(modifier = Modifier.height(8.dp)) }
    }
}

@Composable
private fun GameReviewCard(
    game: SyncedGame,
    deepModelName: String,
    isLoadingPlan: Boolean,
    studyPlan: HybridCoachResult?,
    onRequestStudyPlan: () -> Unit
) {
    Card(
        colors = CardDefaults.cardColors(containerColor = GroundedPalette.Surface),
        border = BorderStroke(1.dp, GroundedPalette.Border),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Top
            ) {
                Text(
                    text = game.title,
                    style = MaterialTheme.typography.titleMedium,
                    color = GroundedPalette.Ink,
                    modifier = Modifier.weight(1f)
                )
                Spacer(modifier = Modifier.size(8.dp))
                StatusPill(
                    label = if (game.isSample) "SAMPLE" else game.platform.uppercase(),
                    containerColor = GroundedPalette.SurfaceMuted,
                    contentColor = GroundedPalette.InkSecondary
                )
            }

            // Figures only from the web app's engine review; a sample game has none.
            val accuracyWhite = game.accuracyWhite
            val accuracyBlack = game.accuracyBlack
            val criticalCount = game.criticalCount
            if (accuracyWhite != null || accuracyBlack != null || criticalCount != null) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    accuracyWhite?.let { OutlinedMetricChip(label = "W", value = "$it%") }
                    accuracyBlack?.let { OutlinedMetricChip(label = "B", value = "$it%") }
                    criticalCount?.let { OutlinedMetricChip(label = "Critical", value = "$it") }
                }
            }

            if (!game.deepReviewSummary.isNullOrBlank()) {
                Text(
                    text = game.deepReviewSummary,
                    style = MaterialTheme.typography.bodyMedium,
                    color = GroundedPalette.InkSecondary
                )
            }

            Button(
                onClick = onRequestStudyPlan,
                enabled = !isLoadingPlan,
                colors = ButtonDefaults.buttonColors(
                    containerColor = GroundedPalette.CloudBlue,
                    contentColor = Color.White
                ),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                if (isLoadingPlan) {
                    CircularProgressIndicator(
                        color = Color.White,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(16.dp)
                    )
                } else {
                    Icon(
                        imageVector = Icons.Filled.CloudQueue,
                        contentDescription = null,
                        modifier = Modifier.size(17.dp)
                    )
                }
                Spacer(modifier = Modifier.size(8.dp))
                Text(
                    text = "Deep Cloud Study Plan ($deepModelName)",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold
                )
            }

            if (studyPlan != null) {
                HorizontalDivider(color = GroundedPalette.Border)
                InferenceOriginBadge(
                    origin = studyPlan.origin,
                    modelLabel = studyPlan.modelLabel,
                    latencyMs = studyPlan.latencyMs,
                    movesChecked = studyPlan.movesChecked
                )
                Text(
                    text = cleanStudyPlanText(studyPlan.text),
                    style = MaterialTheme.typography.bodyMedium,
                    color = GroundedPalette.Ink
                )
                if (!studyPlan.fallbackNote.isNullOrBlank()) {
                    Text(
                        text = studyPlan.fallbackNote,
                        style = MaterialTheme.typography.bodySmall,
                        color = GroundedPalette.Accent
                    )
                }
            }
        }
    }
}
