import { bootstrapKitPalette, clubIdentity } from "@/lib/club-identity";
import { getDatabase } from "@/lib/database";
import { getPostgres, isPostgresConfigured } from "@/lib/postgres";
import { readPostgresOverview, readPostgresTeamAnalytics } from "@/lib/postgres-read";
import { hasPossibleEaCoverageGap } from "@/lib/ea-collection";
import { getLatestEaOverallStats } from "@/lib/club-overall";
import { connection } from "next/server";
import { Suspense } from "react";
import ImportArchiveForm from "./import-archive-form";
import HostedCollectionControl from "./hosted-collection-control";
import { getOwnerAuthStatus } from "@/lib/auth";
import { OwnerLoginForm, OwnerLogoutButton } from "./auth-controls";
import Link from "next/link";
import ClubSidebar from "./club-sidebar";
import {
  getTeamAnalytics,
  type TeamAnalytics,
} from "@/lib/team-analytics";

function ArchiveMetrics({ summary, hosted }: { summary: TeamAnalytics; hosted: boolean }) {
  const hasScoredMatches = summary.scoredMatches > 0;
  const metrics = [
    {
      label: "Archived matches",
        value: String(summary.matches),
      note: hosted ? "Persisted in the hosted archive" : "Persisted in this local archive",
    },
    {
      label: "W-D-L record",
      value: hasScoredMatches
          ? `${summary.wins}-${summary.draws}-${summary.losses}`
          : "—",
      note: hasScoredMatches
          ? `From ${summary.scoredMatches} matches with scores`
        : "No scored matches",
    },
    {
      label: "Goals for",
        value: summary.goalsFor === null ? "—" : String(summary.goalsFor),
      note: hasScoredMatches ? "Scored archived matches" : "No scored matches",
    },
    {
      label: "Coverage",
      value: "Unknown",
      note: "Archive completeness not verified",
    },
  ];

  return (
    <>
      {metrics.map((metric, index) => (
        <article
          className={`metric-panel${metric.label === "W-D-L record" ? " metric-panel-featured" : ""}`}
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
    </>
  );
}

function ArchiveImportChecklist({ matchCount, hosted }: { matchCount: number; hosted: boolean }) {
  const hasImportedMatches = matchCount > 0;
  return (
    <div className="setup-checklist" aria-label="Setup status">
      <div>
        <span className="check-mark">✓</span>
        <span>Single-club identity seeded</span>
        <span className="check-state">READY</span>
      </div>
      <div>
        <span className="check-mark">✓</span>
        <span>{hosted ? "Hosted archive connected" : "Local SQLite storage initialized"}</span>
        <span className="check-state">READY</span>
      </div>
      <div>
        <span className={hasImportedMatches ? "check-mark" : "check-pending"}>
          {hasImportedMatches ? "✓" : "03"}
        </span>
        <span>Archived match history</span>
        <span className={hasImportedMatches ? "check-state" : "check-state pending"}>
          {hasImportedMatches ? `${matchCount} MATCHES` : "NOT IMPORTED"}
        </span>
      </div>
    </div>
  );
}

function RecentMatchesPanel({ summary }: { summary: TeamAnalytics }) {
  return (
    <article className="lower-panel">
      <div className="panel-heading">
        <div><span className="panel-kicker">01 / MATCH CENTRE</span><h2>Recent matches</h2></div>
        <span className="panel-status">
          {summary.matches === 0 ? "NO ARCHIVE" : `${summary.matches} MATCHES`}
        </span>
      </div>
      {summary.recentMatches.length === 0 ? (
        <div className="empty-row">
          <span className="empty-line" />
          <p>Matches will appear here after the first imported match.</p>
        </div>
      ) : (
        <div className="recent-match-list">
          {summary.recentMatches.slice(0, 4).map((match) => (
            <div className="recent-match-row" key={match.id}>
              <span className="recent-match-date">
                {match.playedAt
                  ? new Intl.DateTimeFormat("en-US", {
                      month: "short",
                      day: "numeric",
                      timeZone: summary.timezone,
                    }).format(new Date(match.playedAt))
                  : "DATE UNKNOWN"}
              </span>
              <span className="recent-match-opponent">
                {match.opponentName ?? "OPPONENT NOT RECORDED"}
              </span>
              <strong className="recent-match-score">
                {match.ownScore === null && match.opponentScore === null
                  ? "—"
                  : `${match.ownScore ?? "—"} – ${match.opponentScore ?? "—"}`}
              </strong>
              <span className="recent-match-result">
                {match.result?.toUpperCase() ?? "UNSCORED"}
              </span>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

async function ClubDashboard({
  hosted = false,
  ownerAuthenticated = false,
  ownerConfigured = true,
}: {
  hosted?: boolean;
  ownerAuthenticated?: boolean;
  ownerConfigured?: boolean;
}) {
  await connection();
  let summary: TeamAnalytics;
  let possibleCoverageGap: boolean;
  let overall: ReturnType<typeof getLatestEaOverallStats>;
  let latestRun: { status: string } | undefined;
  let lastSuccess: { completed_at: string } | undefined;
  let hostedCollectorStatus: string | null = null;
  if (hosted) {
    const pool = getPostgres();
    const query = <Row extends object>(text: string, values?: unknown[]) =>
      pool.query<Row>(text, values);
    const [team, overview] = await Promise.all([
      readPostgresTeamAnalytics(query, "all"),
      readPostgresOverview(query),
    ]);
    summary = team;
    possibleCoverageGap = overview.possibleCoverageGap;
    overall = overview.overall;
    latestRun = overview.latestStatus ? { status: overview.latestStatus } : undefined;
    lastSuccess = overview.lastSuccess ? { completed_at: overview.lastSuccess } : undefined;
    const control = await pool.query<{ status: string }>(
      "SELECT status FROM fr3sh.sync_runs WHERE id = $1",
      ["hosted-ea-collection-control-v1"],
    );
    hostedCollectorStatus = control.rows[0]?.status ?? null;
  } else {
    const database = getDatabase();
    summary = getTeamAnalytics(database, "all");
    possibleCoverageGap = hasPossibleEaCoverageGap(database);
    overall = getLatestEaOverallStats(database);
    latestRun = database.prepare(
    `SELECT status FROM sync_runs
     WHERE source = 'ea_api' AND json_extract(item_counts_json, '$.matchType') IS NOT NULL
     ORDER BY started_at DESC, rowid DESC LIMIT 1`,
  ).get() as { status: string } | undefined;
    lastSuccess = database.prepare(
    `SELECT completed_at FROM sync_runs
     WHERE source = 'ea_api' AND status = 'succeeded'
       AND json_extract(item_counts_json, '$.receivedMatches') IS NOT NULL
     ORDER BY completed_at DESC, rowid DESC LIMIT 1`,
  ).get() as { completed_at: string } | undefined;
  }
  const lastSuccessLabel = lastSuccess
    ? new Intl.DateTimeFormat("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: summary.timezone,
      }).format(new Date(lastSuccess.completed_at))
    : "Not yet";
  const collectionStatus = latestRun?.status === "succeeded"
    ? "Last collection succeeded"
    : latestRun?.status === "blocked"
      ? "Blocked or rate-limited"
      : latestRun?.status === "running"
        ? "Collection running"
        : latestRun?.status === "failed"
          ? "Last collection failed"
          : "Not yet checked";

  return (
    <main className="app-shell">
      <ClubSidebar activePage="overview" hosted={hosted} />

      <section className="workspace" id="overview">
        <header className="topbar">
          <div className="breadcrumb">FR3SH FC <span>/</span> OVERVIEW</div>
          <div className="topbar-right">
            <span className="privacy-label"><span aria-hidden="true">◈</span> {hosted ? "PUBLIC CLUB" : "PRIVATE CLUB"}</span>
            {(!hosted || ownerAuthenticated) && <OwnerLogoutButton />}
          </div>
        </header>

        <div className="content">
          {hosted && !ownerAuthenticated && (
            <details className="lower-panel">
              <summary>Owner sign-in</summary>
              {ownerConfigured
                ? <OwnerLoginForm />
                : <p>Owner authentication is not configured in the hosted archive.</p>}
            </details>
          )}
          <section className="club-heading" aria-labelledby="page-title">
            <div className="club-overline"><span /> CLUB OVERVIEW</div>
            <div className="heading-row">
              <div>
                <h1 id="page-title">{clubIdentity.name}</h1>
                <p className="club-meta">
                  <span>{clubIdentity.stadium}</span>
                  <span className="meta-divider">/</span>
                  <span>EA CLUB {clubIdentity.id}</span>
                  <span className="meta-divider">/</span>
                  <span>{clubIdentity.platform}</span>
                </p>
              </div>
              <div className="archive-state">
                <span className="archive-state-dot" />
                <span>{hosted ? "HOSTED ARCHIVE" : "LOCAL ARCHIVE READY"}</span>
              </div>
            </div>
          </section>

          <section className="metric-grid" aria-label="Archive summary">
            <ArchiveMetrics summary={summary} hosted={hosted} />
          </section>

          {overall && (
            <section className="lower-panel" aria-labelledby="overall-stats-title">
              <div className="panel-heading">
                <div><span className="panel-kicker">EA-REPORTED SNAPSHOT</span><h2 id="overall-stats-title">Club overall totals</h2></div>
                <span className="panel-status">SCOPE UNVERIFIED</span>
              </div>
              <dl className="health-list">
                <div><dt>Games played</dt><dd>{overall.gamesPlayed ?? "—"}</dd></div>
                <div><dt>Wins / draws / losses</dt><dd>{overall.wins ?? "—"} / {overall.ties ?? "—"} / {overall.losses ?? "—"}</dd></div>
                <div><dt>Goals for / against</dt><dd>{overall.goals ?? "—"} / {overall.goalsAgainst ?? "—"}</dd></div>
                <div><dt>Playoff games reported</dt><dd>{overall.gamesPlayedPlayoff ?? "—"}</dd></div>
                <div><dt>Snapshot captured</dt><dd>{new Intl.DateTimeFormat("en-US", {
                  dateStyle: "medium", timeStyle: "short", timeZone: summary.timezone,
                }).format(new Date(overall.capturedAt))}</dd></div>
              </dl>
              <p className="health-footnote">
                EA-reported aggregates are separate from archived matches. Their edition,
                competition scope and playoff overlap are unverified; they cannot reconstruct match history.
              </p>
            </section>
          )}

          <section className="setup-panel" aria-labelledby="setup-title">
            <div className="setup-copy">
              <div className="setup-kicker"><span className="setup-icon">!</span> PRESERVATION FIRST</div>
              <h2 id="setup-title">Preserve authorized match history.</h2>
              <p>
                Import an authorized EA clubs/matches or clubs/info JSON response, or archive manifest.
                Original payloads are preserved. Edition and platform for raw responses
                are assigned from this archive and must match the source. EA lifetime totals
                are not treated as archived matches.
              </p>
              <ArchiveImportChecklist matchCount={summary.matches} hosted={hosted} />
              {hosted && !ownerAuthenticated
                ? <p>Sign in as the owner to import an authorized response.</p>
                : <ImportArchiveForm maxBytes={process.env.VERCEL ? 4 * 1024 * 1024 : undefined} />}
            </div>
            <div className="setup-aside">
              <div className="aside-top">
                <span className="aside-label">BOOTSTRAP IDENTITY</span>
                <span className="source-tag">OWNER-SUPPLIED</span>
              </div>
              <div className="club-monogram">F<span>C</span></div>
              <div className="aside-club-name">Fr3sh FC</div>
              <div className="aside-stadium">TIERRA FR3SH</div>
              <div className="swatch-row" aria-label="Candidate home kit colors, not visually verified">
                {bootstrapKitPalette.home.map((color, index) => (
                  <span
                    className="color-swatch"
                    key={`home-kit-${index}`}
                    style={{ backgroundColor: color ?? "transparent" }}
                    title={`${color ?? "Unavailable"} — candidate kit color`}
                  />
                ))}
              </div>
              <p className="swatch-caption">CANDIDATE HOME KIT PALETTE · UNVERIFIED</p>
            </div>
          </section>

          <section className="lower-grid" aria-label="Archive status">
            <RecentMatchesPanel summary={summary} />
            <article className="lower-panel sync-panel">
              <div className="panel-heading">
                <div><span className="panel-kicker">02 / DATA HEALTH</span><h2>Collection status</h2></div>
                <span className="health-mark">!</span>
              </div>
              <dl className="health-list">
                <div><dt>Last successful collection</dt><dd>{lastSuccessLabel}</dd></div>
                <div><dt>History coverage</dt><dd>Unknown</dd></div>
                <div><dt>EA collection</dt><dd>{collectionStatus}</dd></div>
                {hosted && (
                  <div><dt>Automatic collection</dt><dd>{
                    hostedCollectorStatus === "succeeded" ? "Enabled" :
                      hostedCollectorStatus === "blocked" || hostedCollectorStatus === "failed" ? "Paused" : "Not enabled"
                  }</dd></div>
                )}
              </dl>
              {possibleCoverageGap && (
                <p className="health-footnote">
                  Possible history gap: a collection returned 10 entirely new matches.
                  Older matches may not be retrievable; the number missing is unknown.
                </p>
              )}
              <p className="health-footnote">EA Clubs access is undocumented and may be unavailable. Blocked requests will not be bypassed.</p>
              {hosted && ownerAuthenticated && (
                <HostedCollectionControl status={hostedCollectorStatus} running={latestRun?.status === "running"} />
              )}
            </article>
          </section>

          <footer className="page-footer">
            <span>FR3SH FC · CLUB INTELLIGENCE</span>
            <span>ALL TIMES AND RECORDS REQUIRE VERIFIED SOURCE DATA</span>
          </footer>
        </div>
      </section>
    </main>
  );
}

function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth-screen">
      <section className="auth-card">
        <Link className="brand-lockup auth-brand" href="/" aria-label="Fr3sh FC">
          <span className="club-mark" aria-hidden="true">F</span>
          <span>
            <strong>FR3SH FC</strong>
            <small>CLUB INTELLIGENCE</small>
          </span>
        </Link>
        {children}
      </section>
    </main>
  );
}

async function AuthenticatedHome() {
  if (isPostgresConfigured()) {
    const authStatus = await getOwnerAuthStatus();
    return <ClubDashboard hosted ownerAuthenticated={authStatus.authenticated} ownerConfigured={authStatus.configured} />;
  }
  const authStatus = await getOwnerAuthStatus();
  if (!authStatus.configured) {
    return (
      <AuthShell>
        <div className="auth-overline">LOCAL OWNER SETUP</div>
        <h1>Secure the club archive.</h1>
        <p>
          Create a one-time owner password from the project terminal. It is generated
          locally and shown only once.
        </p>
        <code className="auth-command">npm run auth:setup</code>
        <p className="auth-footnote">
          Keep the password in a password manager. Use <code>npm run auth:reset</code> to
          replace it and revoke active sessions.
        </p>
      </AuthShell>
    );
  }

  if (!authStatus.authenticated) {
    return (
      <AuthShell>
        <div className="auth-overline">OWNER SIGN-IN</div>
        <h1>Welcome back.</h1>
        <p>Sign in to access the local Fr3sh FC archive.</p>
        <OwnerLoginForm />
      </AuthShell>
    );
  }

  return <ClubDashboard />;
}

export default function Home() {
  return (
    <Suspense fallback={<div className="auth-loading" role="status">Loading club archive…</div>}>
      <AuthenticatedHome />
    </Suspense>
  );
}
