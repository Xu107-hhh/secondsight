# Unified dialogue implementation plan

User approved the shared dialogue design, including the look conversation layer, on 2026-11-07. Base: 23ff143. Worktree: secondsight-rc24-dialogue-local. Local only.

## Scope and ownership

- Root: TaskService protocol integration, server response consistency, runtime packaging, local version/process isolation and final verification.
- Engine worker: dialogue_service.py and tests/test_unified_dialogue.py. Semantic per-turn planning, canonical signed memory, paired history, evidence tools, bounded updates and identical answer/speech/message text.
- Frontend worker: app.js, task-client.js, desktop-chat.js and focused JS tests. Stable turn IDs, per-scene context handoff, shared message replay. No media implementation changes.
- Independent evaluation worker: frozen regression/heldout corpus and live runner under outputs/rc24统一对话验证. No implementation changes.

Camera, realtime media, PCM playback, VAD, and microphone capture modules are outside scope. app.js edits are limited to conversation callbacks and result presentation.

## Implementation sequence

- [ ] Add opt-in protocol `dialogue_version=1`, `turn_id`, bounded paired `conversation_context`. Validate signed state, image identities and total size before calling the engine. Preserve old API compatibility; every new UI conversational request uses the new protocol.
- [ ] Write failing engine tests for the user's three-turn aid sequence, pending travel confirmation, current-turn-only updates, topic corrections, look paired history and changed-image context, and speech equality. Implement without natural-language keyword allowlists.
- [ ] Preserve legacy product evidence verification as a tool. Registered travel facts retain mode/operator/scope constraints. Optional update failures do not publish unverified product facts or discard old state.
- [ ] Add stable message IDs and unify automatic/replay/full-answer text. Quick/native conversations can contribute dialogue context, not authority or current-frame facts.
- [ ] Add per-instance bounded response deduplication for retry IDs. Distinct local preview and QA ports/processes must reject each other's state.
- [ ] Update runtime allowlist/Docker COPY for new engine module; update VERSION and HTML cache/version labels.
- [ ] Run focused protocol tests, then existing Python/Node checks. Any changed old assertion must be explained by the new interface, not removed to hide a failure.
- [ ] Freeze source identity and run original complete dialogues, then independent heldout dialogues. Save failures and distinguish simulated validation from real model/real browser results.
- [ ] Verify UI typed input and replay text, per-scene retention, current-image binding and cancellation with the existing media tests. Check camera/realtime/audio implementation diff remains empty.
- [ ] Commit only to the local rc24 branch, check exact runtime archive, deliver isolated local URL and truthful validation report. No push/merge/deploy.

## Protocol boundary

`TaskTurnRequest` adds `dialogue_version: 1 | null`, `turn_id: string | null`, and up to six `{role,text}` context entries. State keeps the existing envelope and a signed `dialogue` object. The engine exposes `UnifiedDialogue(service).turn(request,state,started)`; it may call the existing `_process_turn` as a product verification tool, never the outer `process_turn` recursively. Every successful new-protocol result has `message_id`, `message:{id,text}`, and `answer == speech == message.text`.

Scene storage stays isolated. Conversation context is non-authoritative input; prior assistant utterances do not prove user facts or product/policy claims. Visual observations are scoped to the submitted frame, while the user's task goal may persist across frames.
