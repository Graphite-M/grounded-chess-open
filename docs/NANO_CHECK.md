# On-device model diagnostics

The optional `?nano-check` route runs a set of hand-authored legal chess positions through the Live Coach selection flow. It is intended for local diagnostics with a developer's own Firebase configuration and a supported on-device model.

Open the app with `?nano-check` added to the local URL, warm up the on-device model, then start a run. The page displays the response outcome and timing for each position. If an on-device answer is rejected and the app is online, the diagnostic may retry that position in Auto mode to show the normal fallback path.

The cases are composed positions, not records imported from player accounts. The diagnostic page does not add results to app telemetry or saved-answer caches. A JSON file is created only when the user chooses **Download results**. The results describe one local run and should not be read as a general measure of model quality or teaching effectiveness.
