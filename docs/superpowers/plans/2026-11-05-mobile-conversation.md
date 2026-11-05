# Mobile conversation implementation plan

**Goal:** Camera photo questions, quick look, reading and realtime replies share one complete-text mobile conversation. Local acceptance only; no deployment or remote publication.

**Architecture:** Reuse `SecondSightChat` and the existing desktop chat DOM. Add incremental reply updates and scroll-container following without changing request/voice ownership. Mobile camera view shows this single list; legacy result cards remain available to other layouts. Current-image resets remain enforced, with a visible history separator.

## Tasks

- [x] Extend `web/desktop-chat.js` with pending-answer updates, committed latest-reply metadata, history separators and correct container scroll following. Add failing tests first in `tests/desktop-chat.test.cjs`, run then implement; cancelled/settled turns reject late updates.
- [x] In `web/app.js`, connect realtime user/assistant fragments and verified-label replies to one row per spoken input. Reuse existing ordinary/quick rows, record quick errors and cancellation in place. Expose global latest replay in More, preserving realtime if active. New image separates old display but resets input evidence. Remove visible camera-ready instructions while retaining concise screen-reader notification. Cover these behaviors in `tests/task-ui.test.cjs` before implementation.
- [x] In `web/style.css`/`web/index.html`, show the shared mobile list, full paragraphs at 16px with 1.5 line height and scalable text; warm contrasting bubbles, no thumbnails/authors/actions clutter in the camera view. Hide legacy cards and realtime captions while retaining stop/handoff/autoplay recovery controls. Scroll within about 40% viewport; don't force a reader browsing history to bottom. Focus must return to a visible input after responses.
- [x] Browser checks at 320/390/430 widths, long OCR, realtime delta/label turns, changing pictures, older-history scroll, keyboard and 200% text. Existing specialty/desktop regression and appropriate Node/Python/archive checks remain required. No recognition/model/transport changes in this iteration.
- [x] Independently review the integrated change, record limitations and local source backup; switch the local app at 18080 only after checks. Existing 18081 mobile preview remains the user entry. Leave ModelScope rc.5 and all remote refs untouched.

**Verification:** `node --test tests/desktop-chat.test.cjs tests/task-ui.test.cjs`; existing full Node suite; Python regression if shared packaging checks require it; `python scripts/check_runtime.py --ref HEAD`; Playwright fixture with mocked service for deterministic UI and actual cloud smoke for unchanged voice integration. Actual phone/TalkBack acceptance remains separate.
