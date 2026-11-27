package dev.groundedchess.app.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

object GroundedPalette {
    val Paper = Color(0xFFF3F6F7)
    val Surface = Color(0xFFFFFFFF)
    val SurfaceMuted = Color(0xFFEAF0F2)
    val Border = Color(0xFFD2DCE1)
    val Ink = Color(0xFF223342)
    val InkSecondary = Color(0xFF536778)
    val BoardLight = Color(0xFFE0E8EB)
    val BoardDark = Color(0xFF8BA2AE)
    val BoardSelected = Color(0xFFD9A65B)
    val BoardHint = Color(0xFF4F937F)
    val BoardLastMove = Color(0xFFC2D4C8)
    val Accent = Color(0xFFB76B17)
    val AccentContainer = Color(0xFFF6E7D6)
    val OnDeviceGreen = Color(0xFF326D5C)
    val OnDeviceContainer = Color(0xFFDCEEE8)
    val CloudBlue = Color(0xFF275A8A)
    val CloudContainer = Color(0xFFDCE9F5)
    val Danger = Color(0xFFB63B3B)
    val DangerContainer = Color(0xFFF8E1E1)
}

private val GroundedLightColors = lightColorScheme(
    primary = GroundedPalette.OnDeviceGreen,
    onPrimary = Color.White,
    primaryContainer = GroundedPalette.OnDeviceContainer,
    onPrimaryContainer = GroundedPalette.Ink,
    secondary = GroundedPalette.Accent,
    onSecondary = Color.White,
    secondaryContainer = GroundedPalette.AccentContainer,
    onSecondaryContainer = GroundedPalette.Ink,
    tertiary = GroundedPalette.CloudBlue,
    onTertiary = Color.White,
    tertiaryContainer = GroundedPalette.CloudContainer,
    onTertiaryContainer = GroundedPalette.Ink,
    background = GroundedPalette.Paper,
    onBackground = GroundedPalette.Ink,
    surface = GroundedPalette.Surface,
    onSurface = GroundedPalette.Ink,
    surfaceVariant = GroundedPalette.SurfaceMuted,
    onSurfaceVariant = GroundedPalette.InkSecondary,
    outline = GroundedPalette.Border,
    error = GroundedPalette.Danger,
    errorContainer = GroundedPalette.DangerContainer,
    onError = Color.White,
    onErrorContainer = GroundedPalette.Danger
)

private val GroundedTypography = Typography(
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 20.sp,
        lineHeight = 26.sp,
        color = GroundedPalette.Ink
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp,
        color = GroundedPalette.Ink
    ),
    titleSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 18.sp,
        color = GroundedPalette.Ink
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        color = GroundedPalette.Ink
    ),
    bodySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 16.sp,
        color = GroundedPalette.InkSecondary
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp
    ),
    labelSmall = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 14.sp
    )
)

@Composable
fun GroundedChessTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = GroundedLightColors,
        typography = GroundedTypography,
        content = content
    )
}
