import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import {
  createDatabase,
  resolveDatabasePath,
} from "../src/lib/database-core";

async function main() {
  const configuredDirectory = process.env.BACKUP_DIRECTORY;
  const backupDirectory =
    configuredDirectory && path.isAbsolute(configuredDirectory)
      ? configuredDirectory
      : path.join(process.cwd(), configuredDirectory || "backups");
  mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(backupDirectory, 0o700);
  }

  const timestamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  const backupPath = path.join(backupDirectory, `fr3sh-fc-${timestamp}.sqlite`);
  const database = createDatabase(resolveDatabasePath());

  try {
    await database.backup(backupPath);
    console.log(`SQLite backup written to ${backupPath}`);
  } finally {
    database.close();
  }
}

void main();
