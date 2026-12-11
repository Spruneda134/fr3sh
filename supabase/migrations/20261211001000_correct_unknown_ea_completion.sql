-- Correct a former importer bug that stored an unknown EA completion state as 0.
-- Only touch EA-sourced matches whose every preserved revision agrees the
-- completion state was unknown. Original payloads and manually sourced matches
-- are not changed. Safe to run again.
begin;

update fr3sh.matches as m
set is_complete = null, updated_at = now()
where m.source = 'ea_api'
  and m.is_complete = 0
  and exists (
    select 1 from fr3sh.match_raw_revisions r
    where r.match_id = m.id
      and r.source = 'ea_api'
      and r.decoder_version = 'ea-clubs-matches-v1'
      and r.raw_payload_json::jsonb -> 'isComplete' = 'null'::jsonb
  )
  and not exists (
    select 1 from fr3sh.match_raw_revisions r
    where r.match_id = m.id
      and (r.source <> 'ea_api'
        or r.decoder_version <> 'ea-clubs-matches-v1'
        or r.raw_payload_json::jsonb -> 'isComplete' is distinct from 'null'::jsonb)
  );

commit;
