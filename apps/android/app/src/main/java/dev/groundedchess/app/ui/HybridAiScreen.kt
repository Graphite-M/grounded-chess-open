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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudSync
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Memory
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.groundedchess.app.data.UserInferenceMode
import dev.groundedchess.app.theme.GroundedPalette

@Composable
fun HybridAiScreen(
    state: MainUiState,
    onSelectInferenceMode: (UserInferenceMode) -> Unit,
    onWarmUpDownloadClick: () -> Unit,
    onRefreshStatusClick: () -> Unit,
    onFetchRemoteConfigClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text(
            text = "Hybrid AI",
            style = MaterialTheme.typography.titleLarge,
            color = GroundedPalette.Ink
        )

        // 1. AICore / On-Device Gemini Nano Status Card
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
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Memory,
                            contentDescription = null,
                            tint = GroundedPalette.OnDeviceGreen,
                            modifier = Modifier.size(20.dp)
                        )
                        Text(
                            text = "Gemini Nano (AICore)",
                            style = MaterialTheme.typography.titleMedium,
                            color = GroundedPalette.Ink
                        )
                    }
                    val isAvailable = state.onDeviceState.statusLabel.startsWith("Available")
                    StatusPill(
                        label = state.onDeviceState.statusLabel,
                        containerColor = if (isAvailable) GroundedPalette.OnDeviceContainer else GroundedPalette.AccentContainer,
                        contentColor = if (isAvailable) GroundedPalette.OnDeviceGreen else GroundedPalette.Accent
                    )
                }

                if (!state.onDeviceState.modelName.isNullOrBlank()) {
                    KeyValueRow(label = "On-Device Model", value = state.onDeviceState.modelName)
                }

                if (state.onDeviceState.isDownloading) {
                    val progress = if (state.onDeviceState.totalBytes > 0) {
                        (state.onDeviceState.bytesDownloaded.toFloat() / state.onDeviceState.totalBytes.toFloat())
                            .coerceIn(0f, 1f)
                    } else {
                        null
                    }
                    if (progress != null) {
                        LinearProgressIndicator(
                            progress = { progress },
                            modifier = Modifier.fillMaxWidth(),
                            color = GroundedPalette.OnDeviceGreen
                        )
                    } else {
                        LinearProgressIndicator(
                            modifier = Modifier.fillMaxWidth(),
                            color = GroundedPalette.OnDeviceGreen
                        )
                    }
                }

                if (!state.onDeviceState.message.isNullOrBlank()) {
                    Text(
                        text = state.onDeviceState.message,
                        style = MaterialTheme.typography.bodySmall,
                        color = GroundedPalette.InkSecondary
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Button(
                        onClick = onWarmUpDownloadClick,
                        enabled = !state.onDeviceState.isDownloading,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = GroundedPalette.OnDeviceGreen,
                            contentColor = Color.White
                        ),
                        modifier = Modifier.weight(1f),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Download,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                        Spacer(modifier = Modifier.size(6.dp))
                        Text(
                            text = "Warm Up / Download",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold
                        )
                    }

                    OutlinedButton(
                        onClick = onRefreshStatusClick,
                        border = BorderStroke(1.dp, GroundedPalette.Border),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Refresh,
                            contentDescription = "Refresh status",
                            modifier = Modifier.size(16.dp),
                            tint = GroundedPalette.Ink
                        )
                    }
                }
            }
        }

        // 2. InferenceMode Selector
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
                Text(
                    text = "Inference Mode",
                    style = MaterialTheme.typography.titleMedium,
                    color = GroundedPalette.Ink
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    UserInferenceMode.entries.forEach { mode ->
                        val selected = state.inferenceMode == mode
                        FilterChip(
                            selected = selected,
                            onClick = { onSelectInferenceMode(mode) },
                            label = {
                                Text(
                                    text = mode.label,
                                    style = MaterialTheme.typography.labelSmall,
                                    maxLines = 1
                                )
                            },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = GroundedPalette.OnDeviceContainer,
                                selectedLabelColor = GroundedPalette.OnDeviceGreen
                            ),
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }

        // 3. Remote Config Active Parameters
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
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "Remote Config",
                        style = MaterialTheme.typography.titleMedium,
                        color = GroundedPalette.Ink
                    )
                    StatusPill(
                        label = state.remoteConfig.source,
                        containerColor = GroundedPalette.CloudContainer,
                        contentColor = GroundedPalette.CloudBlue
                    )
                }
                KeyValueRow("hybrid_inference_mode", state.remoteConfig.hybridInferenceMode)
                KeyValueRow("cloud_fallback_model", state.remoteConfig.cloudFallbackModel)
                KeyValueRow("cloud_deep_review_model", state.remoteConfig.cloudDeepReviewModel)
                KeyValueRow("deep_review_min_moves", state.remoteConfig.deepReviewMinMoves.toString())

                OutlinedButton(
                    onClick = onFetchRemoteConfigClick,
                    enabled = !state.isFetchingRemoteConfig,
                    border = BorderStroke(1.dp, GroundedPalette.Border),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Icon(
                        imageVector = Icons.Filled.CloudSync,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                        tint = GroundedPalette.CloudBlue
                    )
                    Spacer(modifier = Modifier.size(6.dp))
                    Text(
                        text = if (state.isFetchingRemoteConfig) "Fetching…" else "Fetch Remote Config",
                        style = MaterialTheme.typography.labelMedium,
                        color = GroundedPalette.Ink
                    )
                }
            }
        }

        // 4. App Check, Auth & Firestore Sync Status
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
                Text(
                    text = "Security & Sync",
                    style = MaterialTheme.typography.titleMedium,
                    color = GroundedPalette.Ink
                )
                KeyValueRow("Firebase Config", state.firebaseStatus.configSource)
                KeyValueRow("App Check", state.firebaseStatus.appCheckProvider)
                KeyValueRow(
                    "Auth UID",
                    state.firebaseStatus.authUid?.let {
                        if (it.length > 14) "${it.take(8)}…${it.takeLast(4)}" else it
                    } ?: "Not signed in (Demo)"
                )
                KeyValueRow(
                    "Firestore Cache",
                    if (state.firebaseStatus.firestoreCacheEnabled) "Persistent Offline" else "Memory"
                )
                KeyValueRow(
                    "Synced Items",
                    "${state.firebaseStatus.syncedExerciseCount} drills · ${state.firebaseStatus.syncedGameCount} games"
                )
            }
        }

        // 5. Inference Telemetry Log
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
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "Telemetry",
                        style = MaterialTheme.typography.titleMedium,
                        color = GroundedPalette.Ink
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        OutlinedMetricChip(label = "Nano", value = state.totalOnDeviceCalls.toString())
                        OutlinedMetricChip(label = "Cloud", value = state.totalCloudCalls.toString())
                    }
                }

                if (state.telemetryEvents.isEmpty()) {
                    Text(
                        text = "No inference calls recorded yet.",
                        style = MaterialTheme.typography.bodySmall,
                        color = GroundedPalette.InkSecondary
                    )
                } else {
                    state.telemetryEvents.take(8).forEachIndexed { idx, ev ->
                        if (idx > 0) HorizontalDivider(color = GroundedPalette.Border)
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = ev.task,
                                style = MaterialTheme.typography.labelMedium,
                                color = GroundedPalette.Ink,
                                fontWeight = FontWeight.Medium
                            )
                            InferenceOriginBadge(
                                origin = ev.origin,
                                modelLabel = ev.modelLabel,
                                latencyMs = ev.latencyMs
                            )
                        }
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(8.dp))
    }
}

@Composable
private fun KeyValueRow(label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = GroundedPalette.InkSecondary
        )
        Text(
            text = value,
            style = MaterialTheme.typography.labelSmall,
            fontFamily = FontFamily.Monospace,
            color = GroundedPalette.Ink,
            fontWeight = FontWeight.SemiBold
        )
    }
}
