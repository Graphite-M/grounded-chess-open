package dev.groundedchess.app.ai

import com.google.firebase.ai.type.ThinkingLevel
import dev.groundedchess.app.DebugLog

/**
 * Cloud model rules, the same as the web app's (packages/hybrid-ai/src/config.ts):
 * which model ids Remote Config may select, the safe default, how each model
 * spends its output budget, and how long one model call may take.
 */
object CloudModelPolicy {
    const val DEFAULT_MODEL = "gemini-3.5-flash-lite"

    val ALLOWED_MODELS: List<String> = listOf(
        "gemini-3.5-flash-lite",
        "gemini-3.8-flash",
        "gemini-4-hydrogen"
    )

    /** Deadline of one drill-coach call (the web Live Coach uses the same). */
    const val COACH_DEADLINE_MS = 20_000L

    /** Deadline of one study-plan call (the web study plan and scouting use the same). */
    const val REVIEW_DEADLINE_MS = 45_000L

    /** At most this many model calls per answer: the first choice plus two fallbacks. */
    const val MAX_MODEL_ATTEMPTS = 3

    /**
     * Thinking tokens count against maxOutputTokens, so a thinking model needs
     * room on top of the answer or it stops with MAX_TOKENS before any text.
     */
    data class Profile(val thinkingLevel: ThinkingLevel?, val thinkingHeadroomTokens: Int)

    /** A Remote Config model id, or the default when it is missing or not allowed. */
    fun sanitize(candidate: String?): String {
        val trimmed = candidate?.trim().orEmpty()
        if (trimmed in ALLOWED_MODELS) return trimmed
        if (trimmed.isNotEmpty()) {
            DebugLog.w("Model \"$trimmed\" is not on the allowed list; using $DEFAULT_MODEL.")
        }
        return DEFAULT_MODEL
    }

    /**
     * Measured on the web on 25.11.2026: gemini-4-hydrogen spent a 560-token
     * budget on thoughts and returned no text, and answered at LOW with about
     * 1,000 thought tokens; gemini-3.5-flash-lite reported no thought tokens;
     * gemini-3.8-flash could not be measured, so it gets headroom only.
     */
    fun profile(model: String): Profile = when (model) {
        "gemini-4-hydrogen" -> Profile(ThinkingLevel.LOW, 3072)
        "gemini-3.5-flash-lite" -> Profile(null, 0)
        else -> Profile(null, 2048)
    }
}
