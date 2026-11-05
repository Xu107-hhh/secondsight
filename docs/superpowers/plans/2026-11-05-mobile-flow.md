# Mobile conversation flow implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development for the isolated realtime transport task and independent reviews. Root owns UI/application integration. Tests precede behavior changes.

**Goal:** Keep precise visual questions in a continuous spoken conversation, restore a full viewport camera, and show one current result without accumulated task panels.

**Architecture:** Keep the existing static web/FastAPI application. Realtime transport can suppress a selected turn without closing its peer; the application verifies the current image and speaks the result in place. One presentation owner (task/quick/realtime/none) controls current mobile results. In look mode, a newly selected image replaces the prior image task; aid mode still explicitly accumulates supporting material. Exact label values require current-image transcription and server formatting, never category inference.

**Tech Stack:** Vanilla JavaScript/CSS, Node test runner, FastAPI/unittest, Playwright, Qwen hosted APIs.

## 1. Continuous realtime precise-turn handling

Files: `web/realtime.js`, `tests/realtime.test.cjs` (delegated); application integration in `web/app.js`, `tests/task-ui.test.cjs` (root).
- [x] Add failing event-order tests for a user transcript callback returning `false`: block provider text/audio for this turn, keep camera/microphone/peer alive, resume normal next turn. Test delayed created/done events, interruption, stop and duplicate transcripts.
- [x] Implement the smallest transport gate compatible with documented provider events; do not assume support for undocumented message injection. Preserve cancellation, ASR and session-generation checks.
- [x] Replace label-question handoff with abortable in-place image verification and spoken answer. No editor opening, no appended instruction, no manual resend. A short follow-up such as “现在呢” can retry the same label question on a fresh frame. A new question/stop invalidates pending verification.
- [x] Run `node --test tests/realtime.test.cjs tests/task-ui.test.cjs` and a real cloud synthetic audio/video sequence.

## 2. Current-image verification and ordinary speech

Files: `server.py`, `web/task-api.js`, `tests/test_server_integration.py`, `tests/task-api.test.cjs`, `web/app.js`.
- [x] Add failing tests for label mode: missing/ambiguous label returns a specific retake request without numbers; complete field uses visible quoted text, not guessed expiry; no food-safety promise. Reject unsupported/malformed field structure.
- [x] Extend existing visual request with optional question and bounded label mode. Model transcribes only clear named fields; server validates structure and constructs short answer. Preserve read/describe/observe contracts and request limits.
- [x] Capture the current frame for text/voice image questions, keep uploaded image as explicit current input, and avoid unsolicited task summaries on general look questions. Keep specialized aid/travel task processing and travel confirmation.
- [x] Record useful-answer audio latency, not loading feedback. Retain first-sentence synthesis/prefetch and full read text.

## 3. One current mobile presentation

Files: `web/app.js`, `web/index.html`, `web/style.css`, `tests/task-ui.test.cjs`, browser flow test.
- [x] Add failing tests: task -> quick result -> new upload -> voice/text question has exactly one current result and correct current image; old responses/speech cannot reappear; aid supplements retain existing images.
- [x] Introduce a small explicit presentation switch; clear inactive visible results, keep detailed history out of look view, and keep errors/retry accessible.
- [x] Move saved-list control into More, save/export into specialty details; hide general materials/task summaries from mobile look. Keep full answer/replay/stop and text input accessible. No destructive removal of saved data.
- [x] Camera covers app viewport with no reserved top/bottom padding. Preserve full frame in recognition; still uploads remain legible. Use stable floating controls, one bounded answer overlay, accessible full-text dialog. Respect zoom/large text with reflow rather than forced tiny text.
- [x] Verify normal/mobile/large text layouts and sequences at 320, 390, 430 widths plus landscape. Test keyboard, picker cancellation and camera->upload transitions.

## 4. Review, release and single deployment

User steering on 2026-11-05: finish local implementation/verification and offer local acceptance first. Deployment/publishing below is deferred; do not update the hosted space in this turn.

- [x] Run all Python/Node suites, runtime archive structure checks and real model cases (absent/clear label), realtime continued turns and interruption. Local: 267 Python, 213 Node; 46 archived runtime files. Physical-device checks remain pending.
- [x] Independent spec review then quality review; address blocking findings.
- [ ] Version 3.3.0-rc.6, document evidence/limits, PR and CI, integrate latest master without overwriting team changes.
- [ ] Exact commit source ZIP/Git bundle plus SHA256 manifest, immutable candidate tag, previous deployment recorded.
- [ ] Deploy once to existing `XuYi137/secondsight-v31-mobile`, wait for Running, verify release identity and core hosted flows. Preserve first failures and recovery evidence. Human phone/TalkBack/Huawei acceptance remains explicit pending.
