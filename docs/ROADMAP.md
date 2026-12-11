# Implementation roadmap

Status reflects code in this repository; no external service has been configured.

| Phase | Status | Notes |
|---|---|---|
| 0 — research and validation | In progress | Community implementations reviewed; execution-environment match requests returned 403. Local diagnostics succeeded, and the owner collected 10 league matches. EA permission, edition, other match types, and semantics remain unverified. |
| 1 — preservation first | Local archive and opt-in collector | SQLite, owner login, raw imports, an on-demand identity-checking EA collector, overlap guard and interrupted-run recovery, deduplicated revisions, and safe restore exist. Real league and club-overall responses have been archived separately. Scheduled sync, invite/member roles, and an owner-operated off-device restore remain outstanding. |
| 2 — analytics foundation | Initial team and raw-field slice | Team score summaries, bounded last-N windows, score coverage, recent match rows, and exploratory raw player-field aggregations with eligibility/coverage are implemented. Verified metric registry/decoder, universal filters, profiles, full leaderboards, and exports remain future work. |
| 3 — scoring and enrichment | Not started | Versioned scoring and reviewed manual events remain future work. |
| 4 — sessions and records | Not started | Session overrides, chemistry, records, and awards remain future work. |
| 5 — OpenAI core | Not started; feature disabled | No AI client or analyst tools exist. |
| 6 — advanced enrichment and polish | Not started | Screenshot, voice, clips, saved views, E2E, and deployment remain future work. |

## Next required setup

1. Run `npm run auth:setup` locally and save the generated password in a password manager; keep the single-owner app on localhost and use a durable local disk with an off-device backup destination.
2. Verify EA permission, edition, and field semantics in the intended runtime. The first real league collection succeeded; other match types and repeated live pulls remain unverified.
3. Develop a separate verified decoder and permitted scheduling, if authorized. Continue testing 403/429/empty responses, overlap locking, and restore operations.
4. Keep unsupported live data and unverified EA semantics visibly unavailable.

## Verified in this slice

- `npm test` covers packed RGB conversion, missing/invalid colors, bootstrap persistence/idempotency, external match and appearance uniqueness, repeated imports, corrected revisions, invalid imports, backup restoration, password verification/reset, session expiry/revocation, and login lockout.
- `npm run db:init` applied the import-batch and owner-auth migrations to the existing local database. `npm run db:backup` created a SQLite backup.
- A production-server import smoke test posted the same manifest twice and a corrected revision once: one match and one appearance remained, and the corrected raw revision was appended. The refreshed dashboard returned HTTP 200 and showed the score-derived record.
- The unconfigured-owner smoke test displayed setup, rejected import with HTTP 401, and returned HTTP 409 for login until the CLI owner setup is run.
- An isolated authenticated HTTP smoke test verified cross-origin rejection (403), login and HttpOnly session cookie, dashboard access, successful protected import, logout, and rejection of the old session (401). Its test database was removed afterward.
- `npm run db:restore` restores only to a new path; automated round-trip checks verify integrity, foreign keys, raw payload hashes, row counts, migrations, and session revocation.
- The current local backup restored successfully to a separate schema-v3 copy; it contained no imported archive rows. The populated round-trip case is covered by the automated restore test.
- Team analytics use only archived score fields, retain unscored matches in the selected window, and return unavailable rates when the score denominator is zero. Tests cover W/D/L, score coverage, last-N selection, missing scores, and abandoned matches.
- Player-field tests cover raw totals versus means, explicit zero versus missing/invalid values, rank sample thresholds, and exclusion of explicitly abandoned matches. Semantics remain unverified.
- An isolated production-server/browser smoke test verified team metrics and last-5/all filter submission, the player raw-field leaderboard, invalid-value coverage, abandoned-match exclusion, mean-rating sample threshold, and the dynamic Overview. The test database was removed afterward.
- The shared Overview and Analytics UI now use a more expressive club-inspired visual system, clearer KPI hierarchy, improved controls and tables, and responsive layouts. Isolated browser checks at desktop and 390px mobile widths found no page-level horizontal overflow.
- Synthetic, explicitly labeled EA-shaped test data exercises automatic import, raw event retention, duplicate handling, club-info snapshots and existing analytics. Mocked diagnostics cover 403, 429, network errors, identity, redirects and empty match results. No synthetic data was inserted into the real archive.
- An isolated production-server browser smoke test uploaded a synthetic EA-shaped response through the Overview and confirmed the resulting match and player appeared in Analytics. The isolated test database was removed.
- Mocked collector tests cover exact raw retention, idempotency, 403/429 handling, identity mismatch, empty responses, invalid normalization, overlap recovery, and a possible-gap warning. An isolated production-server smoke test displayed a synthetic collected match and successful collection status. The owner then collected 10 actual league matches; all were new, so older coverage remains unknown.
- `npm run lint` and `npm run build` passed.
