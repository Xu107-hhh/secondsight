# v2 implementation contract

Working branch: `feat/secondsight-v2`, sibling worktree `secondsight-v2`.
Baseline: `v1-finalist-20261028` (`76aa96e`). No deployment or remote push during implementation.

## Shared HTTP contract

`GET /task/health` -> `{ok: boolean, model: string}`. No credentials returned.

`POST /task/turn` JSON:
```
{state: object|null, text: string, images: [{id: string, data_url: string, label: string}],
 action: "turn"|"evidence"|"next"|"end", reuse_aid: boolean}
```
State is an opaque HMAC-signed server-produced JSON snapshot stored only in page memory. The frontend may display `id`, `revision`, `domain` (`aid`/`travel`/`general`), `status`, `goal`, `missing` and `next_steps`. The backend validates all incoming state. State contains image metadata/digests only; resend active photo bytes via images on visual turns. No server persistence, no browser localStorage for task state or photos. Changing domain preserves task history and user conditions, but aid facts require `reuse_aid=true` to influence travel advice. Single-process server restart expires snapshots with actionable 422. Subject-scoped facts and deterministic normalized numeric comparisons prevent two products from overwriting each other; comparisons are an additional response field.

Response:
```
{state: object, answer: string, speech: string,
 evidence: [{source_id: string, title: string, url: string, location: string, quote: string, verified_on: string}],
 missing: string[], next_steps: string[], changes: string[], warnings: string[],
 meta: {model: string, latency_ms: number}}
```
Errors: `{detail: string}`, appropriate 400/413/422/429/502/503/504 codes. No raw upstream payload/keys in messages.

Catalogue: `data/sources.json`, array of `{id,title,url,domain,category,provider,region,model,location,verified_on,effective_on,text}`. Empty effective date means not established, not fabricated. A quote is accepted only if it is a substring of the selected server source. Image observations use only actual image IDs and are labelled model observations, not authoritative quotes. Never turn source or state text into system instructions.

## Ownership

- Backend worker: `task_service.py`, backend tests `tests/test_task*.py`; do not edit server.py or catalogue.
- Frontend worker: `web/index.html`, `web/style.css`, `web/app.js`, new `web/task-api.js`, `web/task-client.js`, frontend tests. Keep existing `web/api.js`, prompts/rag/scenes/eval assets intact for v1 comparison.
- Sources worker: `data/sources.json`, `docs/v2-sources.md`, source validation tests only.
- Root: server integration, Dockerfile, evaluation runner/cases, README, team/rollback documents, review/integration/browser checks.

## Acceptance and truthful reporting

Offline deterministic tests are not AI task completion results. Twenty new cases split 8 aid / 8 travel / 4 cross-task. Live evaluation explicitly skipped without configured credentials. Real phone reader and user tests remain pending unless physically performed. No claim of 95% current accuracy.
