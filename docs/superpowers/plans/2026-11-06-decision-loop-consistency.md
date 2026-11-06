# Decision loop consistency implementation plan

> Implement inline with test-driven-development and verification-before-completion.

**Goal:** Resolve the three failures reproduced in the project review and accepted by the user: catalogue/answer contradiction, search replacing personal advice, and camera continuation revoking earlier evidence.

**Architecture:** Keep model-authored replies. Validate explicit categorical claims against scoped catalogue results. Search supplies untrusted material to a bounded reply synthesis using the existing model; search or synthesis failure preserves the accepted answer. Explicit continuous image input accumulates signed evidence metadata, whereas ordinary snapshot input retains removal semantics. Never retain image bytes server-side.

**Constraints:** Preserve pre-existing dirty work. No commit, push, deployment or service restart in this change. No new dependencies or user controls. Keep source qualifications, candidate isolation, correction and active task boundaries. No new model call on ordinary turns; at most one synthesis after successful search within the total request budget.

## Task 1: Evidence and answer consistency
- [x] Add failing production-path tests for PAS foldability contradiction, correct/qualified statements, and candidate scope.
- [x] Pass explicit catalogue constraints into the authored reply check and repair context. Reject conflicting categorical claims without claiming complete semantic verification.
- [x] Run authored reply tests and full Python regression.

## Task 2: Search participates in the decision
- [x] Add failing tests for preserving personal requirements, updating actual follow-up state, rejected synthesis and deadline exhaustion.
- [x] Inject a bounded synthesis callback into ShoppingWeb; supply original accepted answer, personal/candidate context, source qualifications and search summary. Accept only validated prose; preserve the original answer/state on failure. Bound search plus synthesis by the request deadline.
- [x] Run web/API tests and full Python regression.

## Task 3: Continuous camera evidence
- [x] Add failing tests for next-frame retention, two candidates, explicit snapshot withdrawal, same-ID replacement and frontend transport.
- [x] Add explicit continuous image semantics only for aid turns. Retain a bounded set of signed evidence metadata, validate new observations only against current images, and keep snapshot removal unchanged.
- [x] Run Python and Node regressions and runtime/archive checks.

## Review focus
Negated and conditional claims must not be misread as affirmative claims; A/B statements must use each candidate's evidence; search summaries must not become manufacturer truth; failed synthesis must not change question bookkeeping; repeated frames must stay bounded and explicit removal must still revoke evidence.

## Verification ledger
Baseline from preceding review: Python 652 (642 passed, 10 skipped), Node 365 passed. Three controlled reproductions established the failures; no cloud or device results inferred.

Task 1 complete: catalogue contradiction RED→GREEN; candidate references and questions covered.
Task 2 complete: search no longer replaces accepted advice; actual reply and follow-up are accepted atomically; failed synthesis/deadline leaves base result.
Task 3 complete: explicit continuous input, current-image-only extraction, snapshot revocation and magnifier fact retention covered.
Final review: independent reviewer reproduced source promotion and A/B/conjunction attribution; both fixed with RED→GREEN regressions.
Live investigation: two initial PAS failures retained; exact supplied catalogue echoes were misclassified as seller text. Removed only exact non-user supplied-source echoes; arbitrary invented quotations still rejected. Captured-output replay and subsequent real PAS trial passed. Live prose delegated specification reading; added a failing regression and broadened existing check.
Validation: final full suite, working-tree runtime whitelist and diff checks recorded in docs/implementation/decision-loop-consistency.md. No commits, deployment or restart.
