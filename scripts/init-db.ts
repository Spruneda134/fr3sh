import {
  createDatabase,
  resolveDatabasePath,
} from "../src/lib/database-core";

const databasePath = resolveDatabasePath();
const database = createDatabase(databasePath);
const club = database
  .prepare("SELECT club_name, ea_club_id, platform FROM club_config WHERE singleton = 1")
  .get() as { club_name: string; ea_club_id: string; platform: string } | undefined;

if (!club) {
  database.close();
  throw new Error("SQLite initialized but the Fr3sh FC club configuration is missing.");
}

console.log(`SQLite archive ready at ${databasePath}`);
console.log(`Club: ${club.club_name} (${club.ea_club_id}, ${club.platform})`);
database.close();
