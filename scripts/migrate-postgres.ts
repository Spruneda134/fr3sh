import Database from "better-sqlite3";
import { Client } from "pg";
import { resolveDatabasePath } from "../src/lib/database-core";
import {
  migrateArchiveToPostgres,
  preparePostgresConnectionString,
} from "../src/lib/postgres-migration";

async function main() {
  const connectionString = process.env.FR3SH_POSTGRES_URL;
  if (!connectionString) {
    throw new Error("Set FR3SH_POSTGRES_URL to your private Postgres connection string.");
  }
  const url = preparePostgresConnectionString(connectionString, process.env.FR3SH_POSTGRES_PASSWORD);

  const database = new Database(resolveDatabasePath(), { readonly: true, fileMustExist: true });
  const client = new Client({
    connectionString: url,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 15_000,
  });
  try {
    await client.connect();
    const counts = await migrateArchiveToPostgres(database, (sql, values) => client.query(sql, values));
    console.log("Migration committed and verified. Existing browser sessions were not copied.");
    console.log(JSON.stringify(counts, null, 2));
  } finally {
    try {
      await client.end();
    } finally {
      database.close();
    }
  }
}

main().catch((error: unknown) => {
  if (error instanceof AggregateError) {
    console.error(error.message);
  } else if (error instanceof Error) {
    console.error(`Migration failed: ${error.message}`);
  } else {
    console.error("Migration failed with an unknown error.");
  }
  console.error("If the connection failed during COMMIT, inspect the destination before retrying.");
  process.exitCode = 1;
});
