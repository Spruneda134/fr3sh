# Fr3sh Impact scoring

## Status: not implemented

Fr3sh Impact is intended to be a transparent club-defined score, not an objective football rating. The EA match rating remains separate and unchanged. Scoring must use immutable formula versions, decimal-safe or integer-hundredths arithmetic, position-aware dimensions, explicit coverage thresholds, and itemized per-match explanations.

The initial proposed rule weights, overlap groups, role weights, calibration approach, and sample requirements are recorded in the project implementation brief. They are design proposals, not validated defaults. Before production scoring:

- Validate source metrics and event overlap using archived club data.
- Avoid double-counting parent/child tags and overlapping defensive or turnover counters.
- Keep missing metrics unavailable, never as zero; handle partial/DNF appearances explicitly.
- Mark low-sample baselines provisional and preserve the baseline ID and sample count.
- Backtest role fairness, including goalkeepers and broad position families.
- Store prior versions and recompute without overwriting historical score explanations.

No player scores or rankings are currently calculated.
