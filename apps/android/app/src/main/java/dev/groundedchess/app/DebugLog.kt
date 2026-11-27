package dev.groundedchess.app

import android.util.Log

/** Logcat output for debug builds only; release builds write nothing. */
object DebugLog {
    private const val TAG = "GroundedChess"

    fun i(message: String) {
        if (BuildConfig.DEBUG) Log.i(TAG, message)
    }

    fun w(message: String, error: Throwable? = null) {
        if (BuildConfig.DEBUG) Log.w(TAG, message, error)
    }
}
