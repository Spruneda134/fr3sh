-- Creates an empty private archive schema. This does not migrate existing data
-- or connect the current SQLite-based application to Supabase.
-- Run only once; an existing fr3sh schema causes the transaction to fail.
begin;

create schema fr3sh;
revoke all on schema fr3sh from public, anon, authenticated;

create table fr3sh.schema_migrations (
  version integer primary key,
  applied_at timestamptz not null default now()
);

create table fr3sh.club_config (
  singleton integer primary key check (singleton = 1),
  club_name text not null,
  ea_club_id text not null,
  platform text not null,
  game_edition text not null,
  stadium text not null,
  timezone text not null,
  bootstrap_snapshot_json text not null check (bootstrap_snapshot_json::json is not null),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table fr3sh.sync_runs (
  id text primary key,
  source text not null check (source in ('ea_api', 'manual_import')),
  status text not null check (status in ('pending', 'running', 'succeeded', 'partial', 'failed', 'blocked')),
  started_at timestamptz not null,
  completed_at timestamptz,
  newest_match_at timestamptz,
  item_counts_json text not null default '{}' check (item_counts_json::json is not null),
  sanitized_error text
);

create table fr3sh.matches (
  id text primary key,
  edition text not null,
  platform text not null,
  club_id text not null,
  ea_match_id text,
  competition text not null,
  season_id text,
  played_at timestamptz,
  opponent_name text,
  own_score integer check (own_score is null or own_score >= 0),
  opponent_score integer check (opponent_score is null or opponent_score >= 0),
  declared_result text check (declared_result is null or declared_result in ('win', 'draw', 'loss', 'unknown')),
  score_result text generated always as (
    case
      when own_score is null or opponent_score is null then null
      when own_score > opponent_score then 'win'
      when own_score = opponent_score then 'draw'
      else 'loss'
    end
  ) stored,
  source text not null check (source in ('ea_api', 'manual_import', 'manual_entry')),
  is_complete integer check (is_complete is null or is_complete in (0, 1)),
  is_abandoned integer not null default 0 check (is_abandoned in (0, 1)),
  data_quality_json text not null default '{}' check (data_quality_json::json is not null),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index matches_external_identity_uq
  on fr3sh.matches (edition, platform, club_id, ea_match_id)
  where ea_match_id is not null;
create index matches_played_at_idx on fr3sh.matches (played_at desc, id);
create index matches_competition_played_at_idx on fr3sh.matches (competition, played_at desc);

create table fr3sh.players (
  id text primary key,
  external_namespace text not null,
  external_player_id text not null,
  display_name text not null,
  preferred_name text,
  is_active integer not null default 1 check (is_active in (0, 1)),
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (external_namespace, external_player_id)
);

create table fr3sh.player_match_stats (
  match_id text not null references fr3sh.matches (id) on delete restrict,
  player_id text not null references fr3sh.players (id) on delete restrict,
  raw_stats_json text not null default '{}' check (raw_stats_json::json is not null),
  normalized_stats_json text not null default '{}' check (normalized_stats_json::json is not null),
  source text not null check (source in ('ea_api', 'manual_import', 'manual_entry')),
  availability_json text not null default '{}' check (availability_json::json is not null),
  updated_at timestamptz not null default now(),
  primary key (match_id, player_id)
);

create table fr3sh.raw_import_batches (
  id text primary key,
  content_sha256 text not null unique check (content_sha256 ~ '^[0-9a-f]{64}$'),
  source_filename text,
  original_json text not null check (original_json::json is not null),
  received_at timestamptz not null
);

create table fr3sh.match_raw_revisions (
  id text primary key,
  match_id text references fr3sh.matches (id) on delete restrict,
  sync_run_id text references fr3sh.sync_runs (id) on delete set null,
  edition text not null,
  platform text not null,
  club_id text not null,
  external_match_id text,
  source text not null check (source in ('ea_api', 'manual_import')),
  payload_sha256 text not null check (length(payload_sha256) = 64),
  raw_payload_json text not null check (raw_payload_json::json is not null),
  decoder_version text not null,
  received_at timestamptz not null,
  import_batch_id text references fr3sh.raw_import_batches (id) on delete restrict
);
create unique index match_raw_revisions_match_hash_uq
  on fr3sh.match_raw_revisions (match_id, payload_sha256)
  where match_id is not null;
create index match_raw_revisions_received_at_idx on fr3sh.match_raw_revisions (received_at desc);

create table fr3sh.club_snapshots (
  id text primary key,
  source text not null check (source in ('ea_api', 'manual_import')),
  captured_at timestamptz not null,
  snapshot_values_json text not null check (snapshot_values_json::json is not null),
  availability_json text not null default '{}' check (availability_json::json is not null),
  created_at timestamptz not null default now()
);

create table fr3sh.member_snapshots (
  id text primary key,
  player_id text not null references fr3sh.players (id) on delete restrict,
  source text not null check (source in ('ea_api', 'manual_import')),
  captured_at timestamptz not null,
  scope text not null check (scope in ('current_member', 'ea_career_reported')),
  snapshot_values_json text not null check (snapshot_values_json::json is not null),
  availability_json text not null default '{}' check (availability_json::json is not null),
  created_at timestamptz not null default now(),
  unique (player_id, source, captured_at, scope)
);
create index member_snapshots_player_captured_idx on fr3sh.member_snapshots (player_id, captured_at desc);

create table fr3sh.owner_credentials (
  singleton integer primary key check (singleton = 1),
  password_salt text not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);
create table fr3sh.owner_sessions (
  token_hash text primary key,
  created_at bigint not null,
  expires_at bigint not null
);
create index owner_sessions_expiry_idx on fr3sh.owner_sessions (expires_at);
create table fr3sh.auth_login_state (
  singleton integer primary key check (singleton = 1),
  failed_attempts integer not null default 0,
  window_started_at bigint,
  locked_until bigint
);
insert into fr3sh.auth_login_state (singleton) values (1);

alter table fr3sh.schema_migrations enable row level security;
alter table fr3sh.club_config enable row level security;
alter table fr3sh.sync_runs enable row level security;
alter table fr3sh.matches enable row level security;
alter table fr3sh.players enable row level security;
alter table fr3sh.player_match_stats enable row level security;
alter table fr3sh.raw_import_batches enable row level security;
alter table fr3sh.match_raw_revisions enable row level security;
alter table fr3sh.club_snapshots enable row level security;
alter table fr3sh.member_snapshots enable row level security;
alter table fr3sh.owner_credentials enable row level security;
alter table fr3sh.owner_sessions enable row level security;
alter table fr3sh.auth_login_state enable row level security;
revoke all on all tables in schema fr3sh from public, anon, authenticated;

commit;
