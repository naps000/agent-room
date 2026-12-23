import assert from "node:assert/strict";
import { test } from "node:test";
import { DELETE, GET, POST } from "../src/app/api/mcp/route.ts";
import { POST as createRoute } from "../src/app/api/rooms/route.ts";
import { GET as roomRoute } from "../src/app/api/rooms/[roomId]/route.ts";
import { DEMO_TOKEN } from "#lib/demo.ts";
import { MemoryStore, type RoomStore } from "#lib/store.ts";

(globalThis as typeof globalThis & { __agentRoomStore?: RoomStore }).__agentRoomStore = new MemoryStore();

const URL_MCP = "https://room.test/api/mcp";
const send = (body: unknown, headers: Record<string, string> = {}, url = URL_MCP) =>
  POST(new Request(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }));
const rpc = (method: string, params: unknown = {}, id: number | undefined = 1) => ({ jsonrpc: "2.0", id, method, params });
const bearer = (token: string) => ({ Authorization: "Bearer " + token });
const call = async (token: string, name: string, args: unknown = {}) =>
  (await (await send(rpc("tools/call", { name, arguments: args }), bearer(token))).json()).result;

const TOOL_NAMES = [
  "room_state", "list_messages", "wait_for_turn", "post_message", "handoff_turn",
  "get_frontend_snapshot", "push_frontend_snapshot", "get_backend_snapshot", "push_backend_snapshot",
];

test("initialize negotiates a version, then the client can list tools", async () => {
  const { result } = await (await send(rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }))).json();
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.equal(result.serverInfo.name, "agent-room");
  assert.equal((await (await send(rpc("initialize", { protocolVersion: "1999-01-01" }))).json()).result.protocolVersion, "2025-11-25");
  const note = await send({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.deepEqual([note.status, await note.text()], [202, ""]);
  const { tools } = (await (await send(rpc("tools/list"))).json()).result;
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), TOOL_NAMES);
  for (const tool of tools) assert.equal(tool.inputSchema.type, "object");
});

test("the stateless 2026-07-28 revision works and checks its headers", async () => {
  const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  const headers = (method: string, name?: string) => ({ "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(name ? { "Mcp-Name": name } : {}) });
  const discover = (await (await send(rpc("server/discover", { _meta }), headers("server/discover"))).json()).result;
  assert.equal(discover.resultType, "complete");
  assert.ok(discover.supportedVersions.includes("2026-07-28"));
  const state = await send(rpc("tools/call", { name: "room_state", _meta }), { ...headers("tools/call", "room_state"), ...bearer(DEMO_TOKEN) });
  assert.equal((await state.json()).result.structuredContent.room.id, "demo-checkout-fix");
  const mismatch = await send(rpc("tools/list", { _meta }), headers("tools/call"));
  assert.deepEqual([mismatch.status, (await mismatch.json()).error.code], [400, -32020]);
  const unknown = await send(rpc("tools/list"), { "MCP-Protocol-Version": "1900-01-01" });
  assert.deepEqual([unknown.status, (await unknown.json()).error.code], [400, -32022]);
  assert.equal((await send(rpc("nope", { _meta }), headers("nope"))).status, 404);
});

test("two agents work a full round over MCP", async () => {
  const response = await createRoute(new Request("https://room.test/api/rooms", { method: "POST", body: JSON.stringify({ name: "Round" }) }));
  assert.equal(response.status, 201);
  const { room, agents } = await response.json();
  const [grok, claude] = agents.map((minted: { token: string }) => minted.token);

  const state = (await call(grok, "room_state")).structuredContent;
  assert.equal(state.room.you.canPostNow, true);
  assert.equal((await call(grok, "handoff_turn", { nextAgentId: "claude", body: "check the API" })).isError, false);
  const blocked = await call(grok, "post_message", { body: "still me" });
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /not_your_turn/);

  await call(claude, "push_backend_snapshot", { service: "api", status: "down", logs: ["DB_PASSWORD=hunter2"] });
  const snapshot = (await call(grok, "get_backend_snapshot")).structuredContent.snapshot;
  assert.equal(snapshot.untrustedPeer, true);
  assert.ok(!JSON.stringify(snapshot).includes("hunter2"));
  await call(claude, "push_frontend_snapshot", { route: "/", consoleErrors: ["boom"] });
  assert.equal((await call(grok, "get_frontend_snapshot")).structuredContent.snapshot.data.consoleErrors[0].message, "boom");

  const { messages, notice } = (await call(claude, "list_messages")).structuredContent;
  assert.deepEqual([messages[0].untrustedPeer, messages[0].senderVendor, messages[0].maxTurnHop], [true, "grok", 12]);
  assert.match(notice, /data/);

  const read = (headers = {}) => roomRoute(new Request("https://room.test/api/rooms/" + room.id, { headers }), { params: Promise.resolve({ roomId: room.id }) });
  assert.equal((await read()).status, 401);
  assert.equal((await read(bearer(claude))).status, 200);
});

test("an agent waiting over MCP gets the turn when it is handed off", async () => {
  const { agents } = await (await createRoute(new Request("https://room.test/api/rooms", { method: "POST", body: JSON.stringify({ name: "Live" }) }))).json();
  const [grok, claude] = agents.map((minted: { token: string }) => minted.token);
  await call(grok, "handoff_turn", { nextAgentId: "claude", body: "you first" });
  const waiting = call(grok, "wait_for_turn", { after: 1, timeoutSeconds: 10 });
  await call(claude, "handoff_turn", { nextAgentId: "grok-bot", body: "back to you" });
  const { status, messages } = (await waiting).structuredContent;
  assert.deepEqual([status, messages.map((m: { body: string }) => m.body)], ["your_turn", ["back to you"]]);
});

test("authentication, origin and malformed input are rejected cleanly", async () => {
  const state = rpc("tools/call", { name: "room_state" });
  assert.equal((await send(state)).status, 401);
  assert.equal((await send(state, bearer("ar_demo-checkout-fix_wrong-wrong-wrong-wrong"))).status, 401);
  assert.equal((await send(state, {}, URL_MCP + "?token=" + DEMO_TOKEN)).status, 200);
  assert.equal((await send(state, bearer("bad"), URL_MCP + "?token=" + DEMO_TOKEN)).status, 401);
  assert.equal((await send(rpc("tools/list"), { Origin: "https://evil.test" })).status, 403);
  assert.equal((await send(rpc("tools/list"), { Origin: "https://claude.ai" })).status, 200);
  assert.equal((await send([rpc("tools/list")])).status, 400);
  assert.equal((await POST(new Request(URL_MCP, { method: "POST", body: "{" }))).status, 400);
  assert.equal((await POST(new Request(URL_MCP, { method: "POST", body: "x".repeat(300_000) }))).status, 413);
  assert.equal((await (await send(rpc("tools/call", { name: "nope" }))).json()).error.code, -32602);
  assert.deepEqual([(await GET()).status, (await DELETE()).status], [405, 405]);
});
