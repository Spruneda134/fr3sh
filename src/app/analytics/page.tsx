import { getOwnerAuthStatus } from "@/lib/auth";
import { getDatabase } from "@/lib/database";
import { getPostgres, isPostgresConfigured } from "@/lib/postgres";
import { readPostgresPlayerAnalytics, readPostgresTeamAnalytics } from "@/lib/postgres-read";
import {
  getPlayerMetricLeaderboard,
  PLAYER_METRICS,
  playerMetricKeySchema,
  type PlayerMetricLeaderboard,
} from "@/lib/player-analytics";
import {
  getTeamAnalytics,
  TEAM_ANALYTICS_WINDOWS,
  teamAnalyticsWindowSchema,
  type TeamAnalytics,
} from "@/lib/team-analytics";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import ClubSidebar from "../club-sidebar";
import { OwnerLogoutButton } from "../auth-controls";
import Link from "next/link";

type AnalyticsSearchParams = Promise<{
  metric?: string | string[];
  window?: string | string[];
}>;

function formatPercent(value: number | null) {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

function formatRate(value: number | null) {
  return value === null ? "—" : value.toFixed(2);
}

function formatPlayerValue(value: number | null, aggregation: "sum" | "mean") {
  if (value === null) {
    return "—";
  }
  return aggregation === "mean"
    ? value.toFixed(2)
    : value.toLocaleString("en-US");
}

function formatMatchDate(value: string | null, timezone: string) {
  if (!value) {
    return "TIME NOT RECORDED";
  }
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  }).format(new Date(value));
}

function AnalyticsFilterError() {
  return (
    <main className="auth-screen">
      <section className="auth-card" role="alert">
        <div className="auth-overline">INVALID FILTER</div>
        <h1>Choose supported analytics filters.</h1>
        <p>The requested match window or player field is invalid or repeated.</p>
        <Link className="analytics-reset-link" href="/analytics">
          Reset to all archived matches
        </Link>
      </section>
    </main>
  );
}

async function AnalyticsContent({
  searchParams,
}: {
  searchParams: AnalyticsSearchParams;
}) {
  const hosted = isPostgresConfigured();
  const [query, authStatus] = await Promise.all([
    searchParams,
    hosted ? Promise.resolve(null) : getOwnerAuthStatus(),
  ]);
  if (!hosted && !authStatus?.authenticated) {
    redirect("/");
  }

  const parsedWindow = teamAnalyticsWindowSchema.safeParse(
    query.window === undefined ? "all" : query.window,
  );
  const parsedMetric = playerMetricKeySchema.safeParse(
    query.metric === undefined ? "goals" : query.metric,
  );
  if (!parsedWindow.success || !parsedMetric.success) {
    return <AnalyticsFilterError />;
  }

  let analytics: TeamAnalytics;
  let playerLeaderboard: PlayerMetricLeaderboard;
  if (hosted) {
    const pool = getPostgres();
    const postgresQuery = <Row extends object>(text: string, values?: unknown[]) =>
      pool.query<Row>(text, values);
    [analytics, playerLeaderboard] = await Promise.all([
      readPostgresTeamAnalytics(postgresQuery, parsedWindow.data),
      readPostgresPlayerAnalytics(postgresQuery, parsedWindow.data, parsedMetric.data),
    ]);
  } else {
    const database = getDatabase();
    analytics = getTeamAnalytics(database, parsedWindow.data);
    playerLeaderboard = getPlayerMetricLeaderboard(database, parsedWindow.data, parsedMetric.data);
  }
  const metrics = [
    {
      label: "Matches in scope",
      value: String(analytics.matches),
      note: parsedWindow.data === "all" ? "All archived club matches" : `Last ${parsedWindow.data} club matches`,
    },
    {
      label: "Score coverage",
      value: `${analytics.scoredMatches} / ${analytics.matches}`,
      note: "Both team scores recorded",
    },
    {
      label: "W–D–L record",
      value:
        analytics.scoredMatches === 0
          ? "—"
          : `${analytics.wins}–${analytics.draws}–${analytics.losses}`,
      note: "Unscored matches excluded",
    },
    {
      label: "Win rate",
      value: formatPercent(analytics.winRatePercent),
      note: analytics.scoredMatches > 0 ? `Of ${analytics.scoredMatches} scored matches` : "No scored matches",
    },
    {
      label: "Goals for / against",
      value:
        analytics.goalsFor === null || analytics.goalsAgainst === null
          ? "—"
          : `${analytics.goalsFor} / ${analytics.goalsAgainst}`,
      note: "Score-derived totals",
    },
    {
      label: "Goal difference",
      value:
        analytics.goalDifference === null
          ? "—"
          : analytics.goalDifference > 0
            ? `+${analytics.goalDifference}`
            : String(analytics.goalDifference),
      note: "Across scored matches",
    },
    {
      label: "Goals per scored match",
      value: formatRate(analytics.goalsForPerScoredMatch),
      note: "Goals for ÷ scored matches",
    },
    {
      label: "Clean sheets",
      value:
        analytics.scoredMatches === 0
          ? "—"
          : String(analytics.cleanSheets),
      note: "Opponent score recorded as zero",
    },
  ];

  return (
    <main className="app-shell">
      <ClubSidebar activePage="analytics" hosted={hosted} />
      <section className="workspace">
        <header className="topbar">
          <div className="breadcrumb">FR3SH FC <span>/</span> ANALYTICS</div>
          <div className="topbar-right">
            <span className="privacy-label"><span aria-hidden="true">◈</span> {hosted ? "PUBLIC CLUB" : "PRIVATE CLUB"}</span>
            {!hosted && <OwnerLogoutButton />}
          </div>
        </header>

        <div className="content">
          <section className="club-heading" aria-labelledby="analytics-title">
            <div className="club-overline"><span /> TEAM RESULTS</div>
            <div className="heading-row">
              <div>
                <h1 id="analytics-title">Scoreboard analytics</h1>
                <p className="club-meta">
                  <span>SCORE-DERIVED ARCHIVE METRICS</span>
                  <span className="meta-divider">/</span>
                  <span>{analytics.timezone}</span>
                </p>
              </div>
              <div className="archive-state">
                <span className="archive-state-dot" />
                <span>{hosted ? "HOSTED ARCHIVE" : "LOCAL ARCHIVE"}</span>
              </div>
            </div>
          </section>

          <form action="/analytics" className="analytics-filter" method="get">
            <label htmlFor="analytics-window">Match window</label>
            <select
              defaultValue={parsedWindow.data}
              id="analytics-window"
              name="window"
            >
              {TEAM_ANALYTICS_WINDOWS.map((window) => (
                <option key={window} value={window}>
                  {window === "all" ? "All archived matches" : `Last ${window} club matches`}
                </option>
              ))}
            </select>
            <label htmlFor="analytics-player-metric">Player raw field</label>
            <select
              defaultValue={parsedMetric.data}
              id="analytics-player-metric"
              name="metric"
            >
              {PLAYER_METRICS.map((metric) => (
                <option key={metric.key} value={metric.key}>
                  {metric.label}
                </option>
              ))}
            </select>
            <button className="analytics-filter-button" type="submit">
              Apply filters
            </button>
            <p>
              Last N applies to club matches, including matches without scores. Player
              metrics use only appearances from that window.
            </p>
          </form>

          <section className="analytics-metric-grid" aria-label="Score-derived team metrics">
            {metrics.map((metric, index) => (
              <article
                className={`metric-panel${metric.label === "W–D–L record" ? " metric-panel-featured" : ""}`}
                key={metric.label}
              >
                <div className="metric-topline">
                  <span>{metric.label}</span>
                  <span className="metric-index">0{index + 1}</span>
                </div>
                <strong className="metric-value">{metric.value}</strong>
                <span className="metric-note">{metric.note}</span>
              </article>
            ))}
          </section>

          <p className="analytics-provenance">
            These values use only archived match score fields. Unscored matches remain in
            the selected window but do not enter W–D–L, rates, or goal totals. Abandoned
            matches with recorded scores remain in the score-based record.
            Bootstrap EA lifetime totals and raw player fields are not used in team score metrics.
            EA competition codes use community-observed mappings that remain unverified here.
          </p>

          <section className="lower-panel analytics-match-panel" aria-labelledby="recent-matches-title">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">01 / MATCH LOG</span>
                <h2 id="recent-matches-title">Recent matches in scope</h2>
              </div>
              <span className="panel-status">{analytics.matches} MATCHES</span>
            </div>
            {analytics.recentMatches.length === 0 ? (
              <div className="empty-row">
                <span className="empty-line" />
                <p>No archived matches in this window. Import an authorized manifest from the overview.</p>
              </div>
            ) : (
              <>
                <div className="analytics-table-scroll">
                  <table className="analytics-match-table">
                    <thead>
                      <tr>
                        <th scope="col">Date · {analytics.timezone}</th>
                        <th scope="col">Opponent</th>
                        <th scope="col">Competition</th>
                        <th scope="col">Score</th>
                        <th scope="col">Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analytics.recentMatches.map((match) => (
                        <tr key={match.id}>
                          <td>{formatMatchDate(match.playedAt, analytics.timezone)}</td>
                          <td>{match.opponentName ?? "OPPONENT NOT RECORDED"}</td>
                          <td>{match.competition}</td>
                          <td>
                            {match.ownScore === null && match.opponentScore === null
                              ? "NOT RECORDED"
                              : `${match.ownScore ?? "—"} – ${match.opponentScore ?? "—"}`}
                          </td>
                          <td>
                            <span
                              className={`analytics-result ${match.result ?? "unknown"}`}
                            >
                              {match.result?.toUpperCase() ?? "UNSCORED"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="analytics-table-note">
                  Showing the latest {analytics.recentMatches.length} matches in this window.
                </p>
              </>
            )}
          </section>

          <section className="lower-panel analytics-match-panel analytics-player-panel" aria-labelledby="player-fields-title">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">02 / PLAYER RAW FIELDS</span>
                <h2 id="player-fields-title">{playerLeaderboard.label}</h2>
              </div>
              <span className="panel-status">UNVERIFIED FIELD</span>
            </div>
            <p className="analytics-provenance">
              This view aggregates the selected exact stored raw-stat key. Its semantics have not
              been verified against an EA fixture. Explicit abandoned matches are excluded;
              matches with unknown abandonment status remain included. Missing or malformed values
              are not treated as zero. {playerLeaderboard.aggregation === "mean"
                ? `A rank requires at least ${playerLeaderboard.minimumRankSample} eligible appearances.`
                : "Rank is based on the imported total, not a position-adjusted comparison."}
              {" "}Showing up to 25 of {playerLeaderboard.playersInScope} players in this window.
            </p>
            {playerLeaderboard.players.length === 0 ? (
              <div className="empty-row">
                <span className="empty-line" />
                <p>No player appearances with this field are available in the selected window.</p>
              </div>
            ) : (
              <div className="analytics-table-scroll">
                <table className="analytics-match-table analytics-player-table">
                  <thead>
                    <tr>
                      <th scope="col">Rank</th>
                      <th scope="col">Player</th>
                      <th scope="col">{playerLeaderboard.aggregation === "mean" ? "Mean field value" : "Imported total"}</th>
                      <th scope="col">Appearances</th>
                      <th scope="col">Eligible</th>
                      <th scope="col">Coverage</th>
                      <th scope="col">Invalid values</th>
                    </tr>
                  </thead>
                  <tbody>
                    {playerLeaderboard.players.map((player) => (
                      <tr key={player.playerId}>
                        <td>{player.rank ?? "—"}</td>
                        <td>{player.displayName}</td>
                        <td>{formatPlayerValue(player.value, playerLeaderboard.aggregation)}</td>
                        <td>{player.appearances}</td>
                        <td>{player.eligibleAppearances}</td>
                        <td>
                          {player.coveragePercent === null
                            ? "—"
                            : `${player.coveragePercent.toFixed(1)}%`}
                        </td>
                        <td>{player.invalidValues}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <footer className="page-footer">
            <span>FR3SH FC · CLUB INTELLIGENCE</span>
            <span>PLAYER FIELD SEMANTICS REQUIRE EA FIXTURE VALIDATION</span>
          </footer>
        </div>
      </section>
    </main>
  );
}

export default function AnalyticsPage({
  searchParams,
}: {
  searchParams: AnalyticsSearchParams;
}) {
  return (
    <Suspense fallback={<div className="auth-loading" role="status">Loading analytics…</div>}>
      <AnalyticsContent searchParams={searchParams} />
    </Suspense>
  );
}
