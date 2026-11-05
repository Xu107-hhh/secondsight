# Mobile voice and realtime repair implementation plan

> For agentic workers: use superpowers:subagent-driven-development. User approved implementation; local testing only, no deployment or remote push.

**Goal:** Keep the single full-text camera conversation, make central hold-to-talk reliable, reduce voice waiting, use one online voice, and ground realtime answers in the current view.

**Architecture:** Retain FastAPI and the current browser app. Add a bounded same-origin streaming speech adapter and one browser speech module. Keep native Omni realtime audio for normal interaction; current-image detail checks remain in the existing conversation. Compare Qwen3.7 Flash with the current default before changing the default.

**Tech Stack:** FastAPI, DashScope realtime WebSocket, browser Web Audio/WebSocket, existing Node and Python tests, Playwright CLI.

## Ownership and protocol

- Root: `web/app.js`, `web/index.html`, `web/style.css`, `web/realtime.js`, `task_service.py`, integration tests, model comparison, release/backup records.
- Speech backend worker: `speech_service.py`, speech-only sections of `server.py`, dependency and runtime allowlist updates, `tests/test_speech_service.py` and affected server speech tests.
- Speech browser worker: `web/speech.js`, optional `web/pcm-capture.js`, `tests/speech.test.cjs`. Root integrates the module into the existing app; worker must not edit app.js.
- Reviewer: independent read-only review after integration.

Streaming input: WebSocket `/speech/asr`, same-origin only. Browser sends mono signed PCM16 at 16 kHz as binary frames and `{ "type": "finish" }` once on release. Server sends `{ "type": "ready" }`, optional `{ "type": "partial", "text": "..." }`, exactly one `{ "type": "final", "text": "..." }`, or a safe `{ "type": "error", "message": "..." }`. Disconnect cancels upstream work. Bounded audio bytes, duration, startup and completion waits. No keys in the browser.

Streaming output: POST `/speech/tts` with `{ "text": "..." }`; response is PCM16 mono, 24 kHz (`application/octet-stream`, sample-rate header). Fixed `Serena`, `qwen3-tts-flash-realtime`; client playback rate implements the existing speed preference. HTTP status handles failures before audio; incomplete streams must not count as successful playback. Cancellation closes upstream and clears scheduled audio.

Browser module: `SecondSightSpeech.createSpeech()` exposes `startRecording({signal,onPartial})` -> a recording handle with `ready`, `done`, `finish()` returning final text and `cancel()`, plus `speak(text,{signal,rate,onStart})`. Input permission remains user-initiated. Recording is captured locally immediately while upstream connects with a bounded startup buffer. Root uses the existing recording-turn ownership, frame-at-release and cancellation guards. Existing recording fallback remains only for unavailable browser streaming support; online playback does not silently change voice. Offline OCR retains device speech.

## Tasks

- [x] Preserve clean rc.7 in its existing worktree and verified recovery bundle. Run the existing Node/Python suites as the baseline.
- [x] Add backend speech protocol tests for finish, cancel, malformed/oversized input, origin checks and upstream failures; observe failures, then implement the adapter. Verify against official ASR/TTS protocol and one real cloud fixture without exposing credentials.
- [x] Add browser speech tests for PCM boundaries, abort before/after setup, one final transcript, streaming playback and late-audio suppression; implement the module and run its tests.
- [x] Exercise central mobile hold with actual Chromium touch events (the original phone-only cancellation did not reproduce). Fix the confirmed stream/tap/editor ownership issues; keep one stable hit area and readable click/toggle path. Remove mobile floating stop/process labels; retain global interruption through the primary mic and realtime end control. Three essential UI checks: center hold, one release/one send, playback interruption.
- [x] Reduce mobile bubble background opacity to approximately 70%; keep text opacity and font scaling. Inspect white/dark/busy background and no layout stacking at 320/390/430 widths.
- [x] Align current-image capture with visible mobile viewfinder; retain full images for explicit uploaded-photo reading. Bind every realtime question/check to its current frame and request generation. Ignore incidental acknowledgements without suppressing explicit pending confirmations. Read precise fields only from clear current material; keep missing/ambiguous answers specific.
- [x] Fix native realtime voice to Serena, measure each turn separately, and evaluate VAD/cancellation latency without weakening evidence gates. Integrate streamed ASR/TTS; ordinary cloud answers must use the same voice as quick answers and replay. Keep offline OCR voice explicitly separate.
- [x] Compare 3.7/3.8 on the same small set of clear objects, readable text, missing/ambiguous dates, aid material and rule tasks with matching settings. Record first attempts, latency and available usage. Switch the ordinary default only if the acceptance set supports it; do not claim it replaces Omni.
- [x] Run relevant regressions, complete suites, runtime packaging check, and actual-cloud browser checks. Independently review spec coverage and correctness; fix blockers. Human phone/TalkBack acceptance stays pending until the user tests.
- [x] Commit a new local rc candidate, generate source ZIP/Git bundle/manifest, retain rc.7, and make the verified local candidate available on the existing USB test entry. No ModelScope deployment, GitHub push or published tag.

## Evidence and acceptance

Record user release/VAD end, ASR final, answer availability and actual audio playback start separately; do not count a filler phrase or network response as a spoken answer. Keep first failures and retests distinct. No automatic camera/audio material archival beyond explicitly prepared test fixtures. The natural interaction and accuracy changes must be tested with: bottle -> keyboard -> empty table, missing date, blurry text, incidental "嗯", interruption followed by a new question, and delayed old results. Source-code structure checks are not physical-phone evidence.

Implementation and evidence: see `docs/v3.3-fluid-voice.md`. Phone acceptance remains pending. A 600ms native VAD trial split a paused sentence; final 800ms was behaviorally verified. Keep the original observer failure and the separate behavioral assessment. No general latency reduction percentage is claimed.

Delivery closure: the external `local-rc8-<source SHA>/release-manifest.json` records actual package hashes, restore-import check, and local-entry verification. No remote release is included.
