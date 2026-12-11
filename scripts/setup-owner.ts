import {
  generateOwnerPassword,
  hasOwnerCredential,
  setOwnerPassword,
} from "../src/lib/auth-core";
import {
  createDatabase,
  resolveDatabasePath,
} from "../src/lib/database-core";

async function main() {
  const reset = process.argv.includes("--reset");
  const unexpectedArguments = process.argv.slice(2).filter((argument) => argument !== "--reset");
  if (unexpectedArguments.length > 0) {
    throw new Error(`Unexpected arguments: ${unexpectedArguments.join(", ")}`);
  }

  const database = createDatabase(resolveDatabasePath());
  try {
    const alreadyConfigured = hasOwnerCredential(database);
    if (reset && !alreadyConfigured) {
      throw new Error("Owner authentication has not been configured; run npm run auth:setup.");
    }

    const password = generateOwnerPassword();
    await setOwnerPassword(database, password, reset);
    console.log("Owner password (shown once; save it in a password manager):");
    console.log(password);
    console.log(
      reset
        ? "Existing sessions were revoked."
        : "Owner login is configured. Use this password to sign in on localhost.",
    );
  } finally {
    database.close();
  }
}

void main();
