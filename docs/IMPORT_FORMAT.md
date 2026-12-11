# Authorized JSON imports

The Overview upload accepts original EA `clubs/matches` JSON arrays and `clubs/info` objects as well as the manual manifest below. No manual field mapping is needed for these two EA response shapes. Only import data you are authorized to retain. The whole uploaded JSON is stored verbatim and may include opponent/player information; protect the database and backups.

For `clubs/matches`, every match must contain `clubs["55725"]` and a string or safe numeric `matchId`. The importer maps timestamps, own score, opponent context and own-club player fields using community-observed field names, retains every raw key and encoded event bucket, and stores each match revision. Player data for opponents remains only in the preserved raw payload, not the player roster. Missing scores remain unavailable. Incomplete/abandonment status is unknown; only explicitly marked abandoned matches are excluded by player analytics, so unknown cases remain included. Competition code `1`/`5` is mapped provisionally to league/friendly; other codes remain `unknown`. A blank or malformed score, unsafe numeric value, wrong-club match, ambiguous opponent, empty array, or unsupported shape is rejected rather than silently altered. The 10 MB, 500-match, and 40-own-player-per-match limits also apply.

For `clubs/info`, the keyed club ID and returned name must match the configured club. The original response and a separate club-info snapshot are retained; they are not added to match statistics or automatically applied as branding. Re-imports are deduplicated.

Original `clubs/overallStats` responses are also accepted as a one-item array with the configured club ID. Their exact JSON and club snapshot are preserved separately; aggregate totals never create match records. Missing or invalid displayed counts are unavailable rather than zero.

None of these raw responses contains a verified game-edition/platform assertion. The archive assigns these from its local configuration (`FC27/common-gen5`); check the source context before uploading. The URL alone cannot establish the edition. Other raw EA response types are not yet supported. The separate on-demand collector is described in [EA_API.md](./EA_API.md); it does not schedule collection.

The local import is a versioned manifest, not an assumption about the undocumented EA response shape. It lets an owner map an authorized source response into the archive fields while retaining both the exact uploaded JSON document and each match's complete `rawPayload`. The application does not derive event ordering or decode metrics during this import.

Download the empty starter file from the Overview page. Supply one or more matches using this shape:

```json
{
  "formatVersion": 1,
  "club": {
    "edition": "FC27",
    "platform": "common-gen5",
    "clubId": "55725"
  },
  "matches": [
    {
      "matchId": "EA match ID as text",
      "competition": "verified competition key",
      "seasonId": null,
      "playedAt": "2026-01-01T03:00:00Z",
      "opponentName": "Opponent label",
      "ownScore": 2,
      "opponentScore": 1,
      "declaredResult": null,
      "isComplete": null,
      "isAbandoned": false,
      "playersComplete": null,
      "players": [
        {
          "playerId": "EA player ID as text",
          "playerName": "Player display name",
          "rawStats": {}
        }
      ],
      "rawPayload": {}
    }
  ]
}
```

The example values illustrate the file shape only; they are not real match data. Replace them with authorized source values. `rawPayload` must contain the complete original per-match object. `rawStats` retains the source player-stat object unchanged. Unknown fields in these raw objects are kept.

## Validation and persistence

- The club edition, platform, and ID must exactly match the locally configured identity.
- Match and player IDs are text. IDs are not inferred from names.
- Scores may be integers or digit-only strings. Missing/null scores remain unavailable; blanks, decimals, negatives, and unsafe integers are rejected.
- `playedAt` must be an ISO datetime with an explicit UTC offset. It is normalized to UTC for the indexed match field; the raw payload remains unchanged.
- The import is limited to 10 MB, 500 matches, 40 players per match, and rejects duplicate match/player IDs within one file.
- Each upload is stored verbatim and hashed. Matches are upserted by `(edition, platform, club ID, EA match ID)`; appearances by `(match ID, player ID)`. Repeated identical imports do not add duplicate match, appearance, or raw-revision rows. Changed match payloads append a new immutable raw revision.
- The import is transactional. Validation or persistence failure commits no partial match data.
- This path does not currently decode named EA statistics into normalized metrics, and no score is treated as an EA API verified fact merely because it was imported.

The import endpoint requires the local owner session, rejects cross-origin requests, and is local-only by default: `npm run dev` and `npm start` bind to loopback. Do not bind this app to a public or shared network.
