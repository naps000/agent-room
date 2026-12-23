import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const CLI = "scripts/agent-room-bridge.mjs";
const TOKEN = "ar_rm-0123456789abcdef_" + "a".repeat(48);

test("the bridge outlines a page, scrubs logs and posts to the token's room", async (t) => {
  const received: { path?: string; auth?: string; body: { kind: string; data: Record<string, unknown> } }[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET") {
      response.setHeader("Content-Type", "text/html");
      return response.end('<title>Shop</title><script>var h="<h1>no</h1>"<\/script><main><h1>Checkout &amp; pay</h1><input type="email" aria-label="Email" value="me@x.test"><button><svg></svg></button></main>');
    }
    let raw = "";
    for await (const chunk of request) raw += chunk;
    received.push({ path: request.url, auth: request.headers.authorization, body: JSON.parse(raw) });
    response.end("{}");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const env = { ...process.env, AGENT_ROOM_TOKEN: TOKEN, AGENT_ROOM_URL: base };

  await run(process.execPath, [CLI, "frontend", "--url", base + "/checkout"], { env });
  const log = join(await mkdtemp(join(tmpdir(), "bridge-")), "server.log");
  await writeFile(log, "old line\nAPI_KEY=abc123\nready\n");
  await run(process.execPath, [CLI, "backend", "--service", "api", "--log", log, "--tail", "2", "--check", base + "/health"], { env });

  assert.deepEqual(received.map((item) => item.path), Array(2).fill("/api/rooms/rm-0123456789abcdef/snapshots"));
  assert.equal(received[0].auth, "Bearer " + TOKEN);
  const tree = String(received[0].body.data.a11yTree);
  assert.match(tree, /heading "Checkout & pay" \[level=1\]/);
  assert.match(tree, /button \(no accessible name\)/);
  assert.ok(!tree.includes("no</h1>") && !tree.includes("me@x.test"));
  assert.equal(received[1].body.data.status, "healthy");
  assert.equal(received[1].body.data.logs, "API_KEY=[REDACTED:secret]\nready");

  await assert.rejects(run(process.execPath, [CLI, "frontend", "--url", base, "--base", "http://example.test"], { env }), /plain HTTP/);
});
