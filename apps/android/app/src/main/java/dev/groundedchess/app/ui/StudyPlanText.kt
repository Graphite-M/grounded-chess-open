package dev.groundedchess.app.ui

private val LEADING_BULLET = Regex("^(\\s*)[*-]\\s+")

/**
 * Cleans model markdown for display: removes `**` bold markers and turns lines
 * that start with `* ` or `- ` into "• " bullets.
 */
fun cleanStudyPlanText(raw: String): String =
    raw.lines().joinToString("\n") { line ->
        LEADING_BULLET.replace(line.replace("**", "")) { match -> "${match.groupValues[1]}• " }
    }
