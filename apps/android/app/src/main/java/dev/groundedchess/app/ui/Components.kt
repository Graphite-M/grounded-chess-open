package dev.groundedchess.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.groundedchess.app.data.InferenceOrigin
import dev.groundedchess.app.theme.GroundedPalette
import java.util.Locale

@Composable
fun StatusPill(
    label: String,
    containerColor: Color,
    contentColor: Color,
    modifier: Modifier = Modifier
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(6.dp))
            .background(containerColor)
            .padding(horizontal = 8.dp, vertical = 4.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = contentColor,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            softWrap = false
        )
    }
}

/** "850 ms" under a second, otherwise seconds with one decimal ("5.5 s"), so the pill stays on one line. */
fun formatLatency(latencyMs: Long): String =
    if (latencyMs < 1_000) "$latencyMs ms" else String.format(Locale.US, "%.1f s", latencyMs / 1_000.0)

/**
 * Where an answer came from, as the web app labels it: "On device · Gemini Nano",
 * "Cloud · <model id>" or "Offline coach (no AI)", then "Moves checked" only for
 * a model's answer that passed the move check (`MoveCheck`).
 */
@Composable
fun InferenceOriginBadge(
    origin: InferenceOrigin,
    modelLabel: String,
    latencyMs: Long,
    modifier: Modifier = Modifier,
    movesChecked: Boolean = false
) {
    val (bg, fg, tag) = when (origin) {
        InferenceOrigin.ON_DEVICE -> Triple(
            GroundedPalette.OnDeviceContainer,
            GroundedPalette.OnDeviceGreen,
            "On device"
        )
        InferenceOrigin.IN_CLOUD -> Triple(
            GroundedPalette.CloudContainer,
            GroundedPalette.CloudBlue,
            "Cloud"
        )
        InferenceOrigin.OFFLINE_GROUNDED -> Triple(
            GroundedPalette.AccentContainer,
            GroundedPalette.Accent,
            "OFFLINE"
        )
    }

    FlowRow(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
        itemVerticalAlignment = Alignment.CenterVertically
    ) {
        // The offline coach label already says what it is; models get their place tag.
        val label = if (origin == InferenceOrigin.OFFLINE_GROUNDED) modelLabel else "$tag · $modelLabel"
        StatusPill(label = label, containerColor = bg, contentColor = fg)
        if (movesChecked && origin != InferenceOrigin.OFFLINE_GROUNDED) {
            StatusPill(
                label = "Moves checked",
                containerColor = GroundedPalette.SurfaceMuted,
                contentColor = GroundedPalette.InkSecondary
            )
        }
        StatusPill(
            label = formatLatency(latencyMs),
            containerColor = GroundedPalette.SurfaceMuted,
            contentColor = GroundedPalette.InkSecondary
        )
    }
}

@Composable
fun OutlinedMetricChip(
    label: String,
    value: String,
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .background(GroundedPalette.Surface)
            .border(1.dp, GroundedPalette.Border, RoundedCornerShape(8.dp))
            .padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = GroundedPalette.InkSecondary
        )
        Text(
            text = value,
            style = MaterialTheme.typography.labelMedium,
            color = GroundedPalette.Ink,
            fontWeight = FontWeight.SemiBold
        )
    }
}
