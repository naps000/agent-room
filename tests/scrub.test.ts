import assert from "node:assert/strict";
import { test } from "node:test";
import { scrubText, scrubValue } from "#lib/security.ts";

// Built by joining so secret scanners do not flag these fake values.
const fake = (...parts: string[]) => parts.join("");
const JWT = fake("eyJ", "hbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".", "dozjgNryP4J3jVmNHl0w5N");

const secrets: Record<string, string> = {
  jwt: JWT,
  openai: fake("sk-", "proj-abc123DEF456ghi789"),
  ghp: fake("ghp_", "16C7e42F292c6912E7710c838347Ae178B4a"),
  gho: fake("gho_", "16C7e42F292c6912E7710c838347Ae178B4a"),
  xai: fake("xai-", "0123456789abcdefABCDEF"),
  aws: fake("AKIA", "IOSFODNN7EXAMPLE"),
  postgres: fake("postgres://", "app:hunter2@db.internal:5432/prod"),
  mongo: fake("mongodb+srv://", "app:hunter2@cluster0.example.net/prod"),
  stripe: fake("sk_live_", "4eC39HqLyjWDarjtT1zdp7dc"),
  room: fake("ar_rm-0123456789abcdef_", "0123456789abcdef0123456789abcdef"),
};

test("known credential shapes are redacted wherever they appear", () => {
  for (const [name, secret] of Object.entries(secrets)) {
    for (const text of ["before " + secret + " after", JSON.stringify({ note: secret }), "url?x=" + secret]) {
      const clean = scrubText(text);
      assert.ok(!clean.includes(secret), name + " leaked: " + clean);
      assert.match(clean, /\[REDACTED:/);
    }
  }
});

test("headers, cookies and assignments are redacted", () => {
  const cases: [string, string][] = [
    ["Authorization: Bearer abc.def-ghi123", "abc.def"],
    ["Authorization: Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
    ["curl -H 'Authorization: Bearer opaque12345' https://x.test", "opaque12345"],
    ["Cookie: session=s3cr3t; theme=dark", "s3cr3t"],
    ["Set-Cookie: sid=s3cr3t; HttpOnly; Path=/", "s3cr3t"],
    ["STRIPE_API_KEY=abc123", "abc123"],
    ["export SESSION_SECRET='two words'", "two words"],
    ["NPM_TOKEN: abc123", "abc123"],
    ['{"clientSecret":"abc123"}', "abc123"],
    [JSON.stringify(JSON.stringify({ access_token: "abc123" })), "abc123"],
    ["GET /cb?token=abc123&state=ok", "abc123"],
    ["https://user:abc123@host.test/path", "abc123"],
    ["-----BEGIN RSA PRIVATE KEY-----\nabc123\n-----END RSA PRIVATE KEY-----", "abc123"],
  ];
  for (const [text, secret] of cases) assert.ok(!scrubText(text).includes(secret), text + " => " + scrubText(text));
  assert.match(scrubText("GET /cb?token=abc123&state=ok"), /state=ok/);
});

test("ordinary debugging text survives", () => {
  for (const text of [
    "POST /api/checkout 422 9ms: promoCode is required",
    "max_tokens: 4096",
    "primary_key: id",
    "Bearer authentication is required",
    "JWT_SECRET=undefined",
    "task-force-review-meeting",
    "Press any key to continue",
  ]) assert.equal(scrubText(text), text);
});

test("objects are scrubbed by key, header pair and nested string", () => {
  const clean = scrubValue({
    headers: { authorization: "opaque", "x-request-id": "42" },
    har: [{ name: "Cookie", value: "a=b" }, ["set-cookie", "a=b"]],
    password: 12345,
    nested: [{ log: "DB_PASSWORD=hunter2" }],
    safe: { status: 200, keyboard: "qwerty" },
  });
  const text = JSON.stringify(clean);
  for (const leak of ["opaque", "a=b", "12345", "hunter2"]) assert.ok(!text.includes(leak), leak);
  assert.match(text, /"x-request-id":"42"/);
  assert.match(text, /"keyboard":"qwerty"/);
});

test("scrubbing twice changes nothing and large hostile input stays fast", () => {
  const once = scrubText("Authorization: Bearer abc12345\nCookie: a=b\nAPI_KEY=zzz " + JWT);
  assert.equal(scrubText(once), once);
  const started = performance.now();
  for (const chunk of ["a_", "A", "-----BEGIN PRIVATE KEY-----", "eyJ", "http://a:", "cookie ", "key.", "\\"]) scrubText(chunk.repeat(Math.ceil(250_000 / chunk.length)));
  assert.ok(performance.now() - started < 5000, "took " + (performance.now() - started) + "ms");
});
