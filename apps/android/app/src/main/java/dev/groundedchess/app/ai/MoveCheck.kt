package dev.groundedchess.app.ai

/**
 * The web app's move check (`verifyCoachOutputGrounding` in packages/hybrid-ai),
 * ported: every chess move an answer names in notation must be one the app can
 * verify (the drill's solution and its checked facts, or the moves of the
 * reviewed game). Bare squares in prose ("the pawn on e4") are not moves.
 */
object MoveCheck {
    private val SAN_REGEX = Regex(
        """(?<![A-Za-z0-9_-])(O-O-O[+#]?|O-O[+#]?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][18]=[QRBN][+#]?|[a-h][2-7][+#]?)(?![A-Za-z0-9_-])"""
    )
    private val SQUARE_CONTEXT_PREFIX = Regex(
        """\b(?:on|at|to|from|square|squares|file|rank|controls|control|defends|defend|attacks|attack|targets|target|occupies|weak|key|central|center|the|via|over|toward|towards|into)\s+$""",
        RegexOption.IGNORE_CASE
    )
    private val SQUARE_CONTEXT_SUFFIX = Regex(
        """^\s*(?:square|pawn|bishop|knight|rook|queen|king|outpost)\b""",
        RegexOption.IGNORE_CASE
    )
    private val BARE_PAWN_PUSH = Regex("^[a-h][2-7]$")
    private val DESTINATION = Regex("([a-h][1-8])(?:=[QRBN])?$")

    /** A move without its check, mate or annotation marks. */
    fun normalize(token: String): String = token.trimEnd('+', '#', '!', '?').trim()

    /** Every move written in notation in a text (a PGN, a fact, an answer). */
    fun sanTokens(text: String): List<String> =
        SAN_REGEX.findAll(text).map { it.groupValues[1] }.toList()

    /** True when the text names this move in notation (with or without + or #). */
    fun namesMove(text: String, san: String): Boolean {
        val target = normalize(san)
        return target.isNotEmpty() && sanTokens(text).any { normalize(it) == target }
    }

    /** The moves a text names that are not in `allowedSans`, in order of appearance. */
    fun unverifiedMoves(text: String, allowedSans: Collection<String>): List<String> {
        val allowed = allowedSans.map(::normalize).filter { it.isNotEmpty() }.toSet()
        val allowedDestinations = allowed.mapNotNull { DESTINATION.find(it)?.groupValues?.get(1) }.toSet()
        val flagged = linkedSetOf<String>()
        for (match in SAN_REGEX.findAll(text)) {
            val raw = match.groupValues[1]
            if (normalize(raw) in allowed) continue
            if (BARE_PAWN_PUSH.matches(raw)) {
                val start = match.range.first
                val end = match.range.last + 1
                val before = text.substring(maxOf(0, start - 24), start)
                val after = text.substring(end, minOf(text.length, end + 12))
                if (SQUARE_CONTEXT_PREFIX.containsMatchIn(before) ||
                    SQUARE_CONTEXT_SUFFIX.containsMatchIn(after) ||
                    raw in allowedDestinations
                ) {
                    continue
                }
            }
            flagged += raw
        }
        return flagged.toList()
    }
}
