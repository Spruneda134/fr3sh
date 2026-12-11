import { diagnoseEaConnectivity } from "../src/lib/ea-diagnostic";

async function main() {
  const choice = process.argv[2] ?? "info";
  if (process.argv.length > 3 || (choice !== "info" && choice !== "matches")) {
    console.error("Usage: npm run ea:diagnose -- [info|matches]");
    process.exitCode = 1;
    return;
  }
  console.log(`Read-only EA ${choice} diagnostic; no credentials, retries, or archive writes.`);
  const result = await diagnoseEaConnectivity(fetch, choice);
  console.log(JSON.stringify(result, null, 2));
  if (!["verified-identity", "matches-response", "empty"].includes(result.outcome)) process.exitCode = 1;
}

void main();
