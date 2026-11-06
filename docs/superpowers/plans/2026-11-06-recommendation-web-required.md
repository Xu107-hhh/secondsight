# Recommendation requires web evidence

User requirement: aid material/brand/product recommendations must use web retrieval and return sources, even without an existing candidate. Unavailable retrieval must not leave an unverified recommendation in the answer. Apply to both aid and legacy look-to-aid routes; preserve other work already in this dirty tree.

Approach: extend existing public search query with an explicit recommendation kind using category and closed-list objectives, never raw personal history. Validate indexed sources and candidate brand attribution. Reuse existing bounded synthesis and source UI. Recommendation failures, cooldown and deadline exhaustion return an honest non-recommendation response; parameter lookup retains its existing fallback. Cache retrieval material only. Do not introduce an entry or change unrelated camera/input work.

- [x] RED: no-candidate recommendation routing, negative/ordinary requests, retrieval success with source cards, unavailable/cooldown/deadline/synthesis rejection, and look route.
- [x] Implement recommendation query, search prompt/parser and mandatory failure handling.
- [x] Constrain final recommendations to retrieved brand records; keep search summaries distinct from verified catalogue facts.
- [x] Full offline regressions, independent code review and limited actual search/API verification.
- [x] Reload the existing local test service after verification; no public deployment or git commit.

Verification: 19 new recommendation tests; full Python696 (686pass10skip),Node367pass; diff/runtime checks passed. Independent review findings for synonyms and Chinese candidate attribution reproduced RED→GREEN. Native provider repeatedly returned invalid citation metadata; architecture changed to actual registered-HTTPS-page reading fallback, separately reviewed. Real page retrieval and synthesis replay passed; API failures retained. Local service reloaded, no commit or public deployment.
