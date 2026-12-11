import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseEaConnectivity } from "../src/lib/ea-diagnostic";

test("diagnostic checks one response and stops on a 403 or 429", async () => {
  for (const status of [403, 429]) {
    let calls = 0;
    const request: typeof fetch = async () => {
      calls += 1;
      return new Response("denied", { status, headers: { "retry-after": "120" } });
    };
    const result = await diagnoseEaConnectivity(request);
    assert.equal(result.outcome, status === 403 ? "blocked" : "rate-limited");
    assert.equal(result.retryAfter, "120");
    assert.equal(calls, 1);
  }
});

test("diagnostic validates exact club identity and refuses redirects and malformed JSON", async () => {
  const valid: typeof fetch = async () => Response.json({ "55725": { clubId: 55725, name: "Fr3sh FC" } });
  assert.equal((await diagnoseEaConnectivity(valid)).outcome, "verified-identity");
  const wrong: typeof fetch = async () => Response.json({ "55725": { clubId: 55725, name: "Another Club" } });
  assert.equal((await diagnoseEaConnectivity(wrong)).outcome, "invalid-response");
  const bad: typeof fetch = async () => new Response("<html>challenge</html>", { status: 200 });
  assert.equal((await diagnoseEaConnectivity(bad)).outcome, "invalid-response");
  const redirect: typeof fetch = async () => new Response(null, { status: 302, headers: { location: "https://example.invalid" } });
  assert.equal((await diagnoseEaConnectivity(redirect)).outcome, "redirect");
});

test("diagnostic reports network errors without treating them as HTTP failures", async () => {
  const request: typeof fetch = async () => { throw new TypeError("fetch failed", { cause: new Error("DNS lookup failed") }); };
  const result = await diagnoseEaConnectivity(request);
  assert.equal(result.outcome, "network-error");
  assert.match(result.message, /DNS lookup failed/);
  assert.equal(result.status, undefined);
});

test("match diagnostic distinguishes an empty response and validates club scope", async () => {
  const empty: typeof fetch = async () => Response.json([]);
  assert.equal((await diagnoseEaConnectivity(empty, "matches")).outcome, "empty");
  const valid: typeof fetch = async (url) => {
    assert.match(String(url), /clubs\/matches/);
    return Response.json([{ matchId: "test", clubs: { "55725": {} } }]);
  };
  assert.equal((await diagnoseEaConnectivity(valid, "matches")).matchCount, 1);
  const wrong: typeof fetch = async () => Response.json([{ clubs: { "999": {} } }]);
  assert.equal((await diagnoseEaConnectivity(wrong, "matches")).outcome, "invalid-response");
});
