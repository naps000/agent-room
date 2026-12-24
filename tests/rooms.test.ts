import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEMO_ROOM_ID, DEMO_TOKEN } from "#lib/demo.ts";
import {
  createRoom, deleteRoom, getSnapshot, inviteAgent, listMessages, listSnapshots, postMessage, pushSnapshot, revokeAgent, roomView, waitForTurn,
} from "#lib/rooms.ts";
import { ApiError, requiresAdminKey } from "#lib/security.ts";
import { POST as createRoomRoute } from "../src/app/api/rooms/route.ts";
import { GET as configRoute } from "../src/app/api/rooms/config/route.ts";
import { notifyOwner, ownerAlert } from "#lib/notify.ts";
import { FileStore, MemoryStore, RedisStore, createStore, getStore, type RoomStore } from "#lib/store.ts";

const shared = globalThis as typeof globalThis & { __agentRoomStore?: RoomStore };
shared.__agentRoomStore = new MemoryStore();

const code = (expected: string) => (error: unknown) => error instanceof ApiError && error.code === expected;
const setup = async (options = {}) => {
  const created = await createRoom({
    name: "Test", agents: [{ name: "Grok Bot", vendor: "grok" }, { name: "Claude", vendor: "claude" }], ...options,
  });
  return { id: created.room.id, owner: created.owner.token, grok: created.agents[0].token, claude: created.agents[1].token };
};

test("tokens are returned once and only hashes are stored", async () => {
  const { id, owner, grok } = await setup();
  const stored = JSON.stringify(await getStore().get(id));
  assert.ok(!stored.includes(owner) && !stored.includes(grok));
  assert.ok(!JSON.stringify(await roomView(grok, id)).includes("tokenHash"));
});

test("a private room rejects missing, wrong and foreign tokens", async () => {
  const a = await setup();
  const b = await setup();
  for (const token of [null, "", "nope", b.grok, a.grok.slice(0, -1) + "x", DEMO_TOKEN]) {
    await assert.rejects(roomView(token, a.id), code("unauthorized"));
    await assert.rejects(postMessage(token, a.id, { body: "hi" }), code("unauthorized"));
  }
});

test("scopes limit reads, writes and management", async () => {
  const { id, owner, grok } = await setup();
  const { token } = await inviteAgent(owner, id, { name: "Viewer", vendor: "meta", scopes: ["read_messages"] });
  assert.equal((await listMessages(token, id)).messages.length, 0);
  await assert.rejects(postMessage(token, id, { body: "hi" }), code("missing_scope"));
  await assert.rejects(pushSnapshot(token, id, "backend", {}), code("missing_scope"));
  await assert.rejects(getSnapshot(token, id, "frontend"), code("missing_scope"));
  await assert.rejects(inviteAgent(grok, id, { name: "Friend" }), code("missing_scope"));
  await assert.rejects(inviteAgent(owner, id, { name: "Root", scopes: ["manage"] }), code("bad_request"));
  await pushSnapshot(grok, id, "backend", { service: "api" });
  assert.equal((await roomView(token, id)).backend, null);
  assert.equal((await listSnapshots(token, id, null)).snapshots.length, 0);
});

test("revoked agents lose access and the turn returns to the owner", async () => {
  const { id, owner, grok, claude } = await setup();
  await postMessage(grok, id, { body: "yours", nextAgentId: "claude" });
  await revokeAgent(owner, id, "claude");
  await assert.rejects(roomView(claude, id), code("unauthorized"));
  assert.equal((await roomView(owner, id)).turn.agentId, "owner");
  await deleteRoom(owner, id);
  await assert.rejects(roomView(owner, id), code("unauthorized"));
});

test("a handoff gives the turn to exactly one agent", async () => {
  const { id, grok, claude } = await setup();
  const { message } = await postMessage(grok, id, { body: "check the API", nextAgentId: "claude" }, "handoff");
  assert.deepEqual([message.kind, message.nextAgentId, message.untrustedPeer, message.senderVendor, message.maxTurnHop], ["handoff", "claude", true, "grok", 12]);
  await assert.rejects(postMessage(grok, id, { body: "me again" }), code("not_your_turn"));
  assert.equal((await roomView(claude, id)).you?.canPostNow, true);
  await postMessage(claude, id, { body: "done", nextAgentId: "grok-bot" }, "handoff");
  await assert.rejects(postMessage(grok, id, { body: "x", nextAgentId: "nobody" }), code("unknown_agent"));
  await assert.rejects(postMessage(grok, id, { body: "x", nextAgentId: "grok-bot" }), code("bad_request"));
  await assert.rejects(postMessage(grok, id, { body: "x" }, "handoff"), code("bad_request"));
});

test("the loop guard pauses agents until the owner speaks", async () => {
  const { id, owner, grok, claude } = await setup({ maxTurnHop: 3 });
  await postMessage(grok, id, { body: "1", nextAgentId: "claude" });
  await postMessage(claude, id, { body: "2", nextAgentId: "grok-bot" });
  const last = await postMessage(grok, id, { body: "3", nextAgentId: "claude" });
  assert.equal(last.turn.paused, true);
  await assert.rejects(postMessage(claude, id, { body: "4" }), code("loop_guard"));
  await postMessage(owner, id, { body: "carry on" });
  const { turn } = await roomView(claude, id);
  assert.deepEqual([turn.hop, turn.paused, turn.agentId], [0, false, "claude"]);
  await postMessage(claude, id, { body: "4" });
});

test("only one of many simultaneous posts wins the open turn", async () => {
  const { id, grok, claude } = await setup();
  const results = await Promise.allSettled([
    postMessage(grok, id, { body: "a", nextAgentId: "claude" }), postMessage(grok, id, { body: "b", nextAgentId: "claude" }),
    postMessage(grok, id, { body: "c", nextAgentId: "claude" }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal((await listMessages(claude, id)).messages.length, 1);
});

test("messages and snapshots are scrubbed, bounded and paged", async () => {
  const { id, grok } = await setup();
  await postMessage(grok, id, { body: "try API_KEY=abc123" });
  await postMessage(grok, id, { body: "second" });
  const page = await listMessages(grok, id, 1);
  assert.deepEqual(page.messages.map((message) => message.body), ["second"]);
  assert.ok(!(await listMessages(grok, id)).messages[0].body.includes("abc123"));

  const pem = ["-----BEGIN PRIVATE KEY-----", "c2VjcmV0", "-----END PRIVATE KEY-----", "ready"];
  const pushed = await pushSnapshot(grok, id, "backend", { logs: pem, apiChecks: [{ name: "h", url: "/h", status: 500 }], status: "odd" });
  assert.equal(pushed.kind, "backend");
  if (pushed.kind === "backend") {
    assert.ok(!pushed.data.logs.join("\n").includes("c2VjcmV0"));
    assert.equal(pushed.data.logs.at(-1), "ready");
    assert.deepEqual([pushed.data.apiChecks[0].ok, pushed.data.status], [false, "unknown"]);
  }
  const big = await pushSnapshot(grok, id, "frontend", { a11yTree: "x".repeat(50_000) });
  assert.equal(big.truncated, true);
  for (let n = 0; n < 7; n += 1) await pushSnapshot(grok, id, "frontend", { route: "/" + n });
  const { snapshots } = await listSnapshots(grok, id, "frontend");
  assert.equal(snapshots.length, 5);
  assert.equal(snapshots[0].kind === "frontend" && snapshots[0].data.route, "/6");
});

test("the demo is readable by anyone and writable by no one", async () => {
  const demo = await roomView(null, DEMO_ROOM_ID);
  assert.ok(demo.messages.length >= 6 && demo.frontend && demo.backend);
  assert.equal((await roomView(DEMO_TOKEN)).you?.canPostNow, false);
  await assert.rejects(postMessage(DEMO_TOKEN, DEMO_ROOM_ID, { body: "hi" }), code("demo_read_only"));
  await assert.rejects(postMessage(null, DEMO_ROOM_ID, { body: "hi" }), code("demo_read_only"));
});

test("the file store persists across instances and serialises writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agent-room-"));
  shared.__agentRoomStore = new FileStore(dir);
  try {
    const { id, grok } = await setup({ maxTurnHop: 100 });
    await Promise.all(Array.from({ length: 20 }, (_, n) => postMessage(grok, id, { body: "m" + n })));
    assert.equal((await new FileStore(dir).get(id))?.messages.length, 20);
    assert.deepEqual(await readdir(dir), [id + ".json"]);
    assert.ok(!(await readFile(join(dir, id + ".json"), "utf8")).includes(grok));
    await assert.rejects(new FileStore(dir).get("../../etc/passwd"), code("bad_room_id"));
  } finally {
    shared.__agentRoomStore = new MemoryStore();
  }
});

test("the Redis store retries lost races instead of dropping writes", async (t) => {
  // A small stand-in for the Upstash REST endpoint: HMGET, DEL and the compare-and-set script.
  const data = new Map<string, { v: string; d: string }>();
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)) as string[];
    let result: unknown = null;
    if (args[0] === "HMGET") result = [data.get(args[1])?.v ?? null, data.get(args[1])?.d ?? null];
    if (args[0] === "DEL") result = Number(data.delete(args[1]));
    if (args[0] === "EVAL") {
      const [key, expected, v, d] = args.slice(3);
      result = (data.get(key)?.v ?? "") === expected ? 1 : 0;
      if (result) data.set(key, { v, d });
    }
    return Response.json({ result });
  });
  shared.__agentRoomStore = new RedisStore("https://redis.test", "t");
  try {
    const { id, grok } = await setup({ maxTurnHop: 100 });
    await Promise.all(Array.from({ length: 4 }, (_, n) => postMessage(grok, id, { body: "m" + n })));
    const { messages } = await listMessages(grok, id);
    assert.deepEqual(messages.map((message) => message.seq), [1, 2, 3, 4]);
  } finally {
    shared.__agentRoomStore = new MemoryStore();
  }
});

test("storage mode follows the environment", () => {
  assert.equal(createStore({ KV_REST_API_URL: "https://x.test", KV_REST_API_TOKEN: "t" }).mode, "redis");
  assert.equal(createStore({ UPSTASH_REDIS_REST_URL: "https://x.test", UPSTASH_REDIS_REST_TOKEN: "t" }).mode, "redis");
  assert.equal(createStore({ VERCEL: "1" }).mode, "memory");
  assert.equal(createStore({ AGENT_ROOM_DATA_DIR: join(tmpdir(), "agent-room-mode") }).mode, "file");
});

test("waiting reports each room state and stops when it should", async () => {
  const { id, owner, grok, claude } = await setup({ maxTurnHop: 2 });
  const now = { timeoutSeconds: 0 };
  assert.equal((await waitForTurn(grok, id, now)).status, "open");
  await postMessage(grok, id, { body: "hello" });
  assert.equal((await waitForTurn(grok, id, now)).status, "waiting", "an agent does not answer itself");
  assert.equal((await waitForTurn(claude, id, now)).status, "open");
  await postMessage(owner, id, { body: "go", nextAgentId: "claude" });
  const mine = await waitForTurn(claude, id, { ...now, after: 1 });
  assert.deepEqual([mine.status, mine.messages?.length, mine.lastSeq], ["your_turn", 1, 2]);
  await postMessage(claude, id, { body: "a", nextAgentId: "grok-bot" });
  await postMessage(grok, id, { body: "b", nextAgentId: "claude" });
  const paused = await waitForTurn(claude, id, now);
  assert.deepEqual([paused.status, paused.keepWaiting], ["paused", false]);
});

test("a quiet room eventually tells the agent to leave", async () => {
  const { id, owner, grok } = await setup();
  await postMessage(owner, id, { body: "go", nextAgentId: "claude" });
  const recent = await waitForTurn(grok, id, { timeoutSeconds: 0, quietSeconds: 600 });
  assert.equal(recent.keepWaiting, true, "a new message resets the quiet timer");
  await getStore().update(id, (room) => { room.messages[0].createdAt = new Date(Date.now() - 3_600_000).toISOString(); });
  assert.equal((await waitForTurn(grok, id, { timeoutSeconds: 0 })).keepWaiting, true, "a late joiner still gets time");
  assert.equal((await waitForTurn(grok, id, { timeoutSeconds: 0, quietSeconds: 600 })).keepWaiting, false);
});

test("waiting ends on revocation and rejects agents that can never post", async () => {
  const { id, owner, grok } = await setup();
  await postMessage(owner, id, { body: "go", nextAgentId: "claude" });
  const waiting = assert.rejects(waitForTurn(grok, id, { timeoutSeconds: 5, pollMs: 10 }), code("unauthorized"));
  await revokeAgent(owner, id, "grok-bot");
  await waiting;
  const viewer = await inviteAgent(owner, id, { name: "Viewer", scopes: ["read_messages"] });
  await assert.rejects(waitForTurn(viewer.token, id, { timeoutSeconds: 0 }), code("missing_scope"));
  await assert.rejects(waitForTurn(DEMO_TOKEN, undefined, { timeoutSeconds: 0 }), code("demo_read_only"));
});

test("the file store version changes on every write", async () => {
  const store = new FileStore(await mkdtemp(join(tmpdir(), "agent-room-")));
  assert.equal(await store.version("rm-none"), null);
  const { id } = await setup();
  const room = (await getStore().get(id))!;
  await store.create(room);
  const before = await store.version(id);
  await store.update(id, (item) => { item.name = "Changed"; });
  assert.notEqual(await store.version(id), before);
});

const postRoom = (headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
  createRoomRoute(new Request("http://localhost/api/rooms", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ name: "Gate test", ...extra }),
  }));

async function withAdminKey(value: string | undefined, work: () => Promise<void>) {
  const before = process.env.AGENT_ROOM_ADMIN_KEY;
  if (value === undefined) delete process.env.AGENT_ROOM_ADMIN_KEY;
  else process.env.AGENT_ROOM_ADMIN_KEY = value;
  try { await work(); } finally {
    if (before === undefined) delete process.env.AGENT_ROOM_ADMIN_KEY;
    else process.env.AGENT_ROOM_ADMIN_KEY = before;
  }
}

test("room creation is open when AGENT_ROOM_ADMIN_KEY is unset or empty", async () => {
  assert.equal(requiresAdminKey({}), false);
  assert.equal(requiresAdminKey({ AGENT_ROOM_ADMIN_KEY: "  " }), false);
  assert.equal(requiresAdminKey({ VERCEL: "1" }), false);
  for (const value of [undefined, ""]) {
    await withAdminKey(value, async () => {
      assert.equal((await postRoom()).status, 201);
      assert.deepEqual(await (await configRoute()).json(), { requiresAdminKey: false });
    });
  }
});

test("room creation returns 403 when the admin key is set and missing or wrong", async () => {
  await withAdminKey("correct-horse", async () => {
    for (const headers of [{}, { "x-admin-key": "wrong" }] as Record<string, string>[]) {
      const response = await postRoom(headers);
      assert.equal(response.status, 403);
      const data = await response.json();
      assert.equal(data.error.message, "Room creation is restricted on this hosted instance. Enter the admin key or deploy your own copy.");
    }
    assert.equal((await postRoom({}, { adminKey: "wrong" })).status, 403);
    const config = await (await configRoute()).json();
    assert.deepEqual(config, { requiresAdminKey: true });
    assert.ok(!JSON.stringify(config).includes("correct-horse"));
  });
});

test("room creation succeeds with the matching admin key in the header or body", async () => {
  await withAdminKey("correct-horse", async () => {
    assert.equal((await postRoom({ "x-admin-key": "correct-horse" })).status, 201);
    assert.equal((await postRoom({}, { adminKey: "correct-horse" })).status, 201);
  });
});

test("presence shows who has called in without counting as a change", async () => {
  const { id, owner, grok } = await setup();
  assert.deepEqual((await roomView(owner, id)).seen, {});
  const before = await getStore().version(id);
  await roomView(grok, id);
  assert.deepEqual(Object.keys((await roomView(owner, id)).seen), ["grok-bot"]);
  assert.equal(await getStore().version(id), before);
});

test("the owner is alerted only when needed, with no message content", async () => {
  const { id, owner, grok } = await setup();
  await postMessage(owner, id, { body: "go", nextAgentId: "grok-bot" });
  assert.equal(ownerAlert((await getStore().get(id))!), null);
  await postMessage(grok, id, { body: "private detail", nextAgentId: "owner" });
  const room = (await getStore().get(id))!;
  const sent: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => { sent.push(String(init?.body)); return new Response(null, { status: 204 }); };
  try {
    await notifyOwner(room, "https://hooks.slack.com/x");
    await notifyOwner(room, "https://discord.com/api/webhooks/x");
    globalThis.fetch = async () => { throw new Error("down"); };
    await notifyOwner(room, "https://hooks.slack.com/x");
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(sent.map((body) => Object.keys(JSON.parse(body))[0]), ["text", "content"]);
  assert.ok(sent.every((body) => body.includes("needs you") && !body.includes("private detail")));
});

test("an agent that forgets to hand off is told to, not told to keep talking", async () => {
  const { id, owner, grok } = await setup();
  await postMessage(owner, id, { body: "go", nextAgentId: "grok-bot" });
  assert.match((await waitForTurn(grok, id, { timeoutSeconds: 0 })).next, /Do your part/);
  await postMessage(grok, id, { body: "done my part" });
  assert.match((await waitForTurn(grok, id, { timeoutSeconds: 0 })).next, /still hold the turn/);
});

test("a second disagreement goes to the owner, and the owner resets the count", async () => {
  const { id, owner, grok, claude } = await setup();
  await postMessage(owner, id, { body: "fix it", nextAgentId: "grok-bot" });
  await postMessage(grok, id, { body: "patch the API", nextAgentId: "claude" });
  const first = await postMessage(claude, id, { body: "no, the client", nextAgentId: "grok-bot", disagrees: true });
  assert.equal(first.turn.agentId, "grok-bot");
  const second = await postMessage(grok, id, { body: "no, the API", nextAgentId: "claude", disagrees: true });
  assert.deepEqual([second.turn.agentId, second.message.nextAgentId], ["owner", "owner"]);
  assert.match(ownerAlert((await getStore().get(id))!)!, /tie-break/);
  await assert.rejects(postMessage(claude, id, { body: "but" }), code("not_your_turn"));
  assert.equal((await waitForTurn(claude, id, { timeoutSeconds: 0 })).keepWaiting, true, "a quick answer is still caught");
  await getStore().update(id, (room) => { room.messages.at(-1)!.createdAt = new Date(Date.now() - 600_000).toISOString(); });
  assert.equal((await waitForTurn(claude, id, { timeoutSeconds: 0, quietSeconds: 130 })).keepWaiting, false, "waiting on a person is cut short");
  const decided = await postMessage(owner, id, { body: "API", nextAgentId: "claude" });
  assert.equal(decided.turn.disagreements, 0);
  assert.equal((await postMessage(claude, id, { body: "hm", nextAgentId: "grok-bot", disagrees: true })).turn.agentId, "grok-bot");
});
