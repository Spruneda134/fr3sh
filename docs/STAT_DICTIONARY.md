# Statistical data contract

## Availability rules

- `null` means unavailable, missing, malformed, or not yet verified. Zero is reserved for an explicit source zero or an event's absence in a verified complete and successfully decoded bucket.
- Keep original EA payloads and unknown keys. Never infer event ordering, player-to-player links, precise positions, formation, or shot coordinates from aggregate counts.
- Label source and scope: an EA-reported career total is not an archived-match total. Bootstrap EA totals are not live statistics.
- Store IDs as text. Numeric parsing must reject blank, malformed, unsafe, and out-of-range values rather than silently converting them to zero.
- Any decoder must be versioned and retain unknown event IDs. Duplicate event IDs require fixture-validated handling; do not silently sum them.

## Named fields to validate against live payloads

Candidate per-player fields include `playername`, `pos`, `rating`, `goals`, `assists`, `shots`, `passattempts`, `passesmade`, `tackleattempts`, `tacklesmade`, `saves`, `goalsconceded`, clean-sheet fields, `mom`, `redcards`, `secondsPlayed`, `gameTime`, `wins`, `losses`, `userResult`, and additional observed fields. None are considered validated by this initial scaffold.

Do not assume `secondsPlayed` or `gameTime` is real elapsed or simulated match time. Keep exact positions and formations unknown unless supported by verified source values or approved manual input.

## Derived-stat requirements

Use ratios of sums for pooled efficiency. Return unavailable for a zero denominator. Every rate or ranking should include its denominator, eligible sample size, source coverage, and relevant caveats. Minutes-based rates require validated minutes. Exclude partial/abandoned matches from quality metrics when the metric requires complete play, but retain official match outcomes and raw data.

Do not label event volume as quality, treat a pass-direction partition as a total, equate positioning feedback with tracking data, infer xG/xA, or call aggregate counts a passing network. GK save percentage requires a comparable opponent-shots-on-target denominator and valid attribution.

## Implemented score-only analytics

The initial team-results query uses only persisted `own_score` and `opponent_score` fields:

- Score-based W/D/L, goals for/against, goal difference, goals for per scored match, win rate, and clean sheets.
- Score coverage is `matches with both scores / all matches in the selected window`. Missing scores stay out of W/D/L, goal totals, and rate denominators.
- Supported windows are all archived club matches or the last 5, 10, 20, or 50 club matches. Unscored matches still occupy a place in a last-N window; matches without timestamps sort after dated matches.
- Abandoned matches with recorded scores remain in score-based results. The query does not use bootstrap lifetime totals or decode player raw fields.

Player-field exploration currently aggregates a small explicit list of raw imported keys (`goals`, `assists`, `shots`, `passattempts`, `passesmade`, `tackleattempts`, `tacklesmade`, `saves`, `goalsconceded`, `redcards`, `mom`, `rating`). The first eleven are summed; `rating` is shown as a mean and is not ranked until five eligible appearances. A raw numeric zero is counted as present, missing values stay unavailable, malformed values are counted separately, and explicitly abandoned matches are excluded from player-field samples.

Raw EA matches do not establish abandonment status. They are marked `unknown` in data-quality metadata and remain in these samples unless explicitly flagged abandoned, so the samples may include abandoned matches. Community-observed competition codes are provisional. These are exploratory raw-key views, not validated player metrics. Labels avoid asserting field semantics; no minutes-based rates or event decoder are used. A general metric registry, real club fixture validation, and verified event decoder remain future work.

## EA-reported club overall snapshot

The latest `clubs/overallStats` snapshot displays the source's games played, W/D/L, goals for/against and playoff-games fields separately from archived match analytics. Counts must be explicit, safe non-negative integers; unavailable or malformed values display as unavailable. Edition, competition scope, and whether playoff games overlap the games-played field remain unverified. These aggregates are not individual matches and do not establish a coverage percentage.
