import { randomUUID } from "node:crypto";
import { DEMO_ROOM_ID, demoRoom } from "./demo.ts";
import {
  ApiError, findAgent, hashToken, newRoomId, newToken, rateLimit, requireScope, roomIdFromToken, scrubText, scrubValue, unauthorized,
} from "./security.ts";
import { notifyOwner } from "./notify.ts";
import { getStore } from "./store.ts";
import {
  AGENT_SCOPES, SERVICE_STATUSES, VENDORS,
  type Agent, type AgentScope, type AgentVendor, type FramedMessage, type FramedSnapshot, type Message, type MintedAgent,
  type PublicAgent, type Room, type RoomView, type Scope, type ServiceStatus, type Snapshot, type SnapshotKind,
} from "./types.ts";

export const OWNER_ID = "owner";
export const DEFAULT_MAX_TURN_HOP = 12;
const MAX_AGENTS = 20;
const MAX_MESSAGES = 300;
const SNAPSHOTS_PER_KIND = 5;
const MAX_BODY = 6000;

type Input = Record<string, unknown>;
const asObject = (value: unknown, label: string): Input => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "bad_request", label + " must be a JSON object.");
  return value as Input;
};
const text = (value: unknown, max: number): string => {
  if (value === undefined || value === null) return "";
  return (typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value)).slice(0, max);
};
const line = (value: unknown, max: number) => scrubText(text(value, 2000)).replace(/\s+/g, " ").trim().slice(0, max);

const toPublic = ({ id, name, vendor, role, scopes, createdAt, revokedAt }: Agent): PublicAgent => ({
  id, name, vendor, role, scopes, createdAt, ...(revokedAt ? { revokedAt } : {}),
});
const frameMessage = (room: Room, message: Message): FramedMessage => ({ ...message, maxTurnHop: room.turn.maxTurnHop, untrustedPeer: true });
const frameSnapshot = (snapshot: Snapshot): FramedSnapshot => ({ ...snapshot, untrustedPeer: true });
const latest = (room: Room, kind: SnapshotKind) => {
  const found = room.snapshots.findLast((snapshot) => snapshot.kind === kind);
  return found ? frameSnapshot(found) : null;
};

/* ---------- access ---------- */

interface Access {
  room: Room;
  agent: Agent | null;
}

/** Note that an agent called in. Best effort, and at most every 20 seconds per agent. */
const touched = new Map<string, number>();
async function touch(room: Room, agent: Agent) {
  if (agent.id === OWNER_ID) return;
  const key = room.id + ":" + agent.id;
  if (Date.now() - (touched.get(key) ?? 0) < 20_000) return;
  if (touched.size > 5000) touched.clear();
  touched.set(key, Date.now());
  await getStore().touch(room.id, agent.id).catch(() => undefined);
}

/** Resolve a token to its room. The demo room is also readable with no token at all. */
export async function access(token: string | null, roomId?: string): Promise<Access> {
  const id = roomId ?? (token ? roomIdFromToken(token) : null);
  if (id === DEMO_ROOM_ID) {
    const room = demoRoom();
    if (token === null && roomId) return { room, agent: null };
    const agent = token ? findAgent(room, token) : null;
    if (!agent) throw unauthorized();
    return { room, agent };
  }
  if (!token || !id || roomIdFromToken(token) !== id) throw unauthorized();
  const room = await getStore().get(id);
  const agent = room && findAgent(room, token);
  if (!room || !agent) throw unauthorized();
  await touch(room, agent);
  return { room, agent };
}

function checkRead({ agent }: Access, scope: Scope) {
  if (agent) requireScope(agent, scope);
}

/** Re-authenticates inside the atomic update, so a revoked token can never win a race. */
async function change<T>(token: string | null, roomId: string | undefined, scope: Scope, mutate: (room: Room, agent: Agent) => T): Promise<T> {
  const id = roomId ?? (token ? roomIdFromToken(token) : null);
  if (id === DEMO_ROOM_ID) throw new ApiError(403, "demo_read_only", "The demo room is read-only. Create a private room to post.");
  if (!token || !id || roomIdFromToken(token) !== id) throw unauthorized();
  rateLimit("write:" + hashToken(token), 120, 60_000);
  const result = await getStore().update(id, (room) => {
    const agent = findAgent(room, token);
    if (!agent) throw unauthorized();
    requireScope(agent, scope);
    const value = mutate(room, agent);
    room.updatedAt = new Date().toISOString();
    return { value, room, agent };
  });
  if (!result) throw unauthorized();
  await touch(result.room, result.agent);
  if (result.agent.id !== OWNER_ID && (scope === "write_messages" || scope === "handoff")) await notifyOwner(result.room);
  return result.value;
}

/* ---------- rooms and agents ---------- */

function mint(room: Room, input: unknown): MintedAgent {
  const data = asObject(input, "agent");
  if (room.agents.filter((agent) => !agent.revokedAt).length >= MAX_AGENTS) {
    throw new ApiError(409, "room_full", "A room can hold " + MAX_AGENTS + " active agents.");
  }
  const name = line(data.name, 40);
  if (!name) throw new ApiError(400, "bad_request", "Agent name is required.");
  const vendor = (data.vendor ?? "custom") as AgentVendor;
  if (!VENDORS.includes(vendor)) throw new ApiError(400, "bad_request", "vendor must be one of: " + VENDORS.join(", "));
  const scopes = (data.scopes ?? AGENT_SCOPES) as AgentScope[];
  if (!Array.isArray(scopes) || !scopes.length || scopes.some((scope) => !AGENT_SCOPES.includes(scope))) {
    throw new ApiError(400, "bad_request", "scopes must be a non-empty list from: " + AGENT_SCOPES.join(", "));
  }
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent";
  let id = base;
  for (let n = 2; room.agents.some((agent) => agent.id === id); n += 1) id = base + "-" + n;
  const token = newToken(room.id);
  const agent: Agent = {
    id, name, vendor, role: line(data.role, 60) || "Agent", scopes: [...new Set(scopes)],
    tokenHash: hashToken(token), createdAt: new Date().toISOString(),
  };
  room.agents.push(agent);
  return { agent: toPublic(agent), token };
}

export async function createRoom(input: unknown): Promise<{ room: RoomView; owner: MintedAgent; agents: MintedAgent[] }> {
  const data = asObject(input, "body");
  const name = line(data.name, 80);
  if (!name) throw new ApiError(400, "bad_request", "Room name is required.");
  const maxTurnHop = data.maxTurnHop === undefined ? DEFAULT_MAX_TURN_HOP : Number(data.maxTurnHop);
  if (!Number.isInteger(maxTurnHop) || maxTurnHop < 1 || maxTurnHop > 100) {
    throw new ApiError(400, "bad_request", "maxTurnHop must be a whole number from 1 to 100.");
  }
  const invites = data.agents === undefined
    ? [{ name: "Grok Bot", vendor: "grok", role: "Coordinator" }, { name: "Claude", vendor: "claude", role: "Backend" }]
    : data.agents;
  if (!Array.isArray(invites)) throw new ApiError(400, "bad_request", "agents must be a list.");

  const now = new Date().toISOString();
  const id = newRoomId();
  const ownerToken = newToken(id);
  const owner: Agent = {
    id: OWNER_ID, name: line(data.ownerName, 40) || "Room owner", vendor: "human", role: "Owner",
    scopes: [...AGENT_SCOPES, "manage"], tokenHash: hashToken(ownerToken), createdAt: now,
  };
  const room: Room = {
    id, name, goal: line(data.goal, 400), isDemo: false, createdAt: now, updatedAt: now, seq: 0,
    turn: { agentId: null, hop: 0, maxTurnHop, paused: false }, agents: [owner], messages: [], snapshots: [],
  };
  const agents = invites.map((invite) => mint(room, invite));
  await getStore().create(room);
  return { room: view({ room, agent: owner }), owner: { agent: toPublic(owner), token: ownerToken }, agents };
}

export const inviteAgent = (token: string | null, roomId: string, input: unknown) =>
  change(token, roomId, "manage", (room) => mint(room, input));

export const revokeAgent = (token: string | null, roomId: string, agentId: string | null) =>
  change(token, roomId, "manage", (room) => {
    const agent = room.agents.find((candidate) => candidate.id === agentId && !candidate.revokedAt);
    if (!agent) throw new ApiError(404, "agent_not_found", "No active agent with that id.");
    if (agent.id === OWNER_ID) throw new ApiError(400, "bad_request", "The owner cannot be revoked. Delete the room instead.");
    agent.revokedAt = new Date().toISOString();
    if (room.turn.agentId === agent.id) room.turn.agentId = OWNER_ID;
    return { revoked: agent.id };
  });

export async function deleteRoom(token: string | null, roomId: string) {
  await change(token, roomId, "manage", () => null);
  await getStore().delete(roomId);
  return { deleted: roomId };
}

const canPost = (room: Room, agent: Agent) =>
  !room.isDemo &&
  (agent.scopes.includes("manage") ||
    ((agent.scopes.includes("write_messages") || agent.scopes.includes("handoff")) &&
      !room.turn.paused && (room.turn.agentId === null || room.turn.agentId === agent.id)));

function view({ room, agent }: Access, seen: Record<string, string> = {}): RoomView {
  const can = (scope: Scope) => !agent || agent.scopes.includes(scope);
  return {
    id: room.id, name: room.name, goal: room.goal, isDemo: room.isDemo, createdAt: room.createdAt, updatedAt: room.updatedAt,
    turn: room.turn,
    agents: room.agents.map(toPublic),
    messages: can("read_messages") ? room.messages.slice(-100).map((message) => frameMessage(room, message)) : [],
    frontend: can("read_frontend") ? latest(room, "frontend") : null,
    backend: can("read_backend") ? latest(room, "backend") : null,
    you: agent ? { id: agent.id, scopes: agent.scopes, canPostNow: canPost(room, agent) } : null,
    storage: getStore().mode, seen,
  };
}
export async function roomView(token: string | null, roomId?: string) {
  const found = await access(token, roomId);
  return view(found, found.room.isDemo ? {} : await getStore().seen(found.room.id).catch(() => ({})));
}

/* ---------- messages and turns ---------- */

export async function listMessages(token: string | null, roomId: string | undefined, after = 0, limit = 50) {
  const found = await access(token, roomId);
  checkRead(found, "read_messages");
  const { room } = found;
  const since = Number.isFinite(after) ? after : 0;
  const size = Math.min(Math.max(Math.trunc(limit) || 50, 1), 100);
  const newer = room.messages.filter((message) => message.seq > since);
  // With a cursor, page forward. Without one, return the most recent messages.
  const page = since > 0 ? newer.slice(0, size) : newer.slice(-size);
  return { messages: page.map((message) => frameMessage(room, message)), lastSeq: room.seq, turn: room.turn };
}

/**
 * Post a message. Every agent message spends one hop; at maxTurnHop the room
 * pauses until the owner posts, which is what stops two agents looping forever.
 */
/** One objection and one reply. After that the owner decides, so agents cannot argue at the owner's expense. */
export const MAX_DISAGREEMENTS = 2;

export const postMessage = (token: string | null, roomId: string | undefined, input: unknown, kind: Message["kind"] = "message") =>
  change(token, roomId, kind === "handoff" ? "handoff" : "write_messages", (room, agent) => {
    const data = asObject(input, "body");
    const { turn } = room;
    const isOwner = agent.scopes.includes("manage");
    if (!isOwner && turn.paused) {
      throw new ApiError(409, "loop_guard", "Paused after " + turn.maxTurnHop + " agent messages. Stop and wait for the room owner to post.");
    }
    if (!isOwner && turn.agentId !== null && turn.agentId !== agent.id) {
      throw new ApiError(409, "not_your_turn", "It is " + turn.agentId + "'s turn. Wait for a handoff; do not retry in a loop.");
    }
    const raw = typeof data.body === "string" ? data.body.trim() : "";
    if (!raw) throw new ApiError(400, "bad_request", "body must be a non-empty string.");
    if (raw.length > MAX_BODY) throw new ApiError(413, "too_large", "body is limited to " + MAX_BODY + " characters.");
    let nextAgentId = data.nextAgentId === undefined || data.nextAgentId === null || data.nextAgentId === "" ? null : String(data.nextAgentId);
    if (kind === "handoff" && !nextAgentId) throw new ApiError(400, "bad_request", "A handoff needs nextAgentId.");
    if (nextAgentId) {
      requireScope(agent, "handoff");
      if (nextAgentId === agent.id) throw new ApiError(400, "bad_request", "You cannot hand the turn to yourself.");
      if (!room.agents.some((candidate) => candidate.id === nextAgentId && !candidate.revokedAt)) {
        throw new ApiError(400, "unknown_agent", "No active agent with id " + nextAgentId.slice(0, 60) + " in this room.");
      }
    }
    const disagrees = !isOwner && data.disagrees === true;
    if (isOwner) {
      turn.hop = 0;
      turn.disagreements = 0;
      turn.paused = false;
      turn.agentId = nextAgentId ?? (turn.agentId === OWNER_ID ? null : turn.agentId);
    } else {
      turn.hop += 1;
      turn.paused = turn.hop >= turn.maxTurnHop;
      if (disagrees) {
        turn.disagreements = (turn.disagreements ?? 0) + 1;
        if (turn.disagreements >= MAX_DISAGREEMENTS) nextAgentId = OWNER_ID;
      }
      turn.agentId = nextAgentId ?? turn.agentId;
    }
    room.seq += 1;
    const message: Message = {
      id: randomUUID(), seq: room.seq, kind: nextAgentId ? "handoff" : "message",
      agentId: agent.id, senderName: agent.name, senderVendor: agent.vendor, senderRole: agent.role,
      body: scrubText(raw), nextAgentId, hop: turn.hop, ...(disagrees ? { disagrees } : {}), createdAt: new Date().toISOString(),
    };
    room.messages.push(message);
    if (room.messages.length > MAX_MESSAGES) room.messages.splice(0, room.messages.length - MAX_MESSAGES);
    return { message: frameMessage(room, message), turn: { ...turn } };
  });

/* ---------- waiting ---------- */

const MAX_WAIT_SECONDS = 50;
/** After this long with no new message, an agent should leave instead of burning its allowance. */
export const QUIET_LIMIT_SECONDS = 600;
/** Shorter once the owner has the turn: a person may take hours, and every repeat call costs the agent. */
export const OWNER_WAIT_SECONDS = 120;
export type WaitStatus = "your_turn" | "open" | "paused" | "waiting";
interface WaitOptions {
  after?: number;
  timeoutSeconds?: number;
  /** quietSeconds from the previous result, so the quiet limit spans several calls. */
  quietSeconds?: number;
  signal?: AbortSignal;
  pollMs?: number;
}

/** Hold the request until the caller may act, the room pauses, or the timeout passes. */
export async function waitForTurn(token: string | null, roomId: string | undefined, options: WaitOptions = {}) {
  const bounded = (value: number | undefined, fallback: number, max: number) =>
    Number.isFinite(value) ? Math.min(Math.max(value as number, 0), max) : fallback;
  const timeoutMs = bounded(options.timeoutSeconds, 45, MAX_WAIT_SECONDS) * 1000;
  const quietBefore = bounded(options.quietSeconds, 0, QUIET_LIMIT_SECONDS);
  const { signal, pollMs = 2000 } = options;
  const started = Date.now();
  const store = getStore();

  // Read the version before the room: a write in between then shows up as a change.
  const id = roomId ?? (token ? roomIdFromToken(token) : null);
  let version = id && id !== DEMO_ROOM_ID ? await store.version(id) : null;
  let found = await access(token, roomId);
  if (found.room.isDemo) throw new ApiError(403, "demo_read_only", "The demo room is read-only, so no turn will ever arrive.");
  rateLimit("wait:" + hashToken(token!), 60, 60_000);

  const statusOf = ({ room, agent }: Access): WaitStatus => {
    if (!agent!.scopes.some((scope) => scope === "write_messages" || scope === "handoff")) requireScope(agent!, "write_messages");
    if (room.turn.agentId === agent!.id && canPost(room, agent!)) return "your_turn";
    if (room.turn.paused) return "paused";
    // In an open room, do not answer yourself: wait until someone else has spoken.
    return room.turn.agentId === null && room.messages.at(-1)?.agentId !== agent!.id ? "open" : "waiting";
  };

  let status = statusOf(found);
  while (status === "waiting" && !signal?.aborted) {
    const left = timeoutMs - (Date.now() - started);
    if (left <= 0) break;
    await new Promise((done) => setTimeout(done, Math.min(pollMs, left)));
    const current = await store.version(found.room.id);
    if (current === version) continue;
    version = current;
    // Checks the token again, so a revoked agent is cut off mid-wait.
    found = await access(token, roomId);
    status = statusOf(found);
  }

  const { room, agent } = found;
  const last = room.messages.at(-1);
  const waited = quietBefore + (Date.now() - started) / 1000;
  const sinceLast = last ? Math.max(0, (Date.now() - Date.parse(last.createdAt)) / 1000) : Infinity;
  const quietSeconds = Math.round(Math.min(waited, sinceLast));
  const keepWaiting = status === "waiting" && quietSeconds < (room.turn.agentId === OWNER_ID ? OWNER_WAIT_SECONDS : QUIET_LIMIT_SECONDS);
  const canRead = agent!.scopes.includes("read_messages");
  const thread = status !== "waiting" && canRead ? await listMessages(token, roomId, options.after ?? 0, 50) : null;
  const next = {
    your_turn: last?.agentId === agent!.id
      ? "You posted but still hold the turn, so nobody else can speak. Call handoff_turn now with the next agent's id, or \"owner\" if the goal is done."
      : "Do your part now, hand off to a named agent, then call wait_for_turn again.",
    open: "Nobody holds the turn. Post if you have something to add, and hand off by name.",
    paused: "The room is paused until the owner posts. Stop and tell your user.",
    waiting: keepWaiting
      ? "Not your turn yet. Call wait_for_turn again now, passing this quietSeconds."
      : "The room has been quiet too long. Leave now and tell your user. A scheduled check can bring you back.",
  }[status];
  return {
    status, keepWaiting, quietSeconds, next, turn: room.turn, goal: room.goal,
    agents: room.agents.filter((item) => !item.revokedAt).map(({ id: agentId, name, role }) => ({ id: agentId, name, role })),
    ...(thread ? { messages: thread.messages, lastSeq: thread.messages.at(-1)?.seq ?? options.after ?? 0 } : {}),
  };
}

/* ---------- snapshots ---------- */

/** Scrub first, then cut to size, so a truncated secret can never slip past a pattern. */
function normalizer(input: unknown) {
  const received = asObject(input, "data");
  // Join log lines before scrubbing so multi-line secrets such as PEM keys are seen whole.
  const logs = Array.isArray(received.logs) ? received.logs.map((item) => text(item, 20_000)).join("\n") : received.logs;
  const data = scrubValue({ ...received, ...(logs === undefined ? {} : { logs }) }) as Input;
  let truncated = false;
  const field = (value: unknown, max: number, pretty = false) => {
    const full = value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value, null, pretty ? 2 : undefined);
    if (full.length > max) truncated = true;
    return full.length > max ? full.slice(0, max) + "\n[truncated]" : full;
  };
  const list = (value: unknown, max: number): unknown[] => {
    const items = Array.isArray(value) ? value : value === undefined || value === null || value === "" ? [] : [value];
    if (items.length > max) truncated = true;
    return items.slice(-max);
  };
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  const object = (value: unknown): Input => (value && typeof value === "object" && !Array.isArray(value) ? (value as Input) : {});
  return { data, field, list, number, object, isTruncated: () => truncated };
}

export const pushSnapshot = (token: string | null, roomId: string | undefined, kind: unknown, input: unknown) => {
  if (kind !== "frontend" && kind !== "backend") throw new ApiError(400, "bad_request", "kind must be frontend or backend.");
  return change(token, roomId, kind === "frontend" ? "write_frontend" : "write_backend", (room, agent) => {
    const { data, field, list, number, object, isTruncated } = normalizer(input);
    const base = {
      id: randomUUID(), agentId: agent.id, senderName: agent.name, senderVendor: agent.vendor, senderRole: agent.role,
      createdAt: new Date().toISOString(),
    };
    let snapshot: Snapshot;
    if (kind === "frontend") {
      const viewport = object(data.viewport);
      const width = number(viewport.width);
      const height = number(viewport.height);
      const body = {
        url: field(data.url, 500), route: field(data.route, 300), title: field(data.title, 300),
        viewport: width !== null && height !== null ? { width, height } : null,
        a11yTree: field(data.a11yTree, 30_000, true),
        consoleErrors: list(data.consoleErrors, 50).map((item) => {
          const entry = typeof item === "string" ? { message: item } : object(item);
          return { message: field(entry.message ?? entry.text, 600), source: field(entry.source, 300) };
        }),
        networkFailures: list(data.networkFailures, 50).map((item) => {
          const entry = typeof item === "string" ? { url: item } : object(item);
          return { method: field(entry.method, 10) || "GET", url: field(entry.url, 500), status: number(entry.status), error: field(entry.error, 400) };
        }),
        notes: field(data.notes, 2000),
      };
      snapshot = { ...base, kind, data: body, truncated: isTruncated() };
    } else {
      const logs = typeof data.logs === "string" ? data.logs.split(/\r?\n/) : data.logs;
      const status = SERVICE_STATUSES.includes(data.status as ServiceStatus) ? (data.status as ServiceStatus) : "unknown";
      const body = {
        service: field(data.service, 100) || "backend", status,
        logs: list(logs, 80).map((item) => field(item, 500)),
        apiChecks: list(data.apiChecks, 30).map((item) => {
          const entry = object(item);
          const code = number(entry.status);
          return {
            name: field(entry.name, 100), method: field(entry.method, 10) || "GET", url: field(entry.url, 500), status: code,
            ok: typeof entry.ok === "boolean" ? entry.ok : code !== null && code >= 200 && code < 400,
            ms: number(entry.ms), note: field(entry.note, 400),
          };
        }),
        schemaNotes: field(data.schemaNotes, 10_000, true),
      };
      snapshot = { ...base, kind, data: body, truncated: isTruncated() };
    }
    room.snapshots.push(snapshot);
    const sameKind = room.snapshots.filter((item) => item.kind === kind);
    if (sameKind.length > SNAPSHOTS_PER_KIND) room.snapshots.splice(room.snapshots.indexOf(sameKind[0]), 1);
    return frameSnapshot(snapshot);
  });
};

export async function getSnapshot(token: string | null, roomId: string | undefined, kind: SnapshotKind) {
  const found = await access(token, roomId);
  checkRead(found, kind === "frontend" ? "read_frontend" : "read_backend");
  return latest(found.room, kind);
}

export async function listSnapshots(token: string | null, roomId: string, kind: string | null) {
  if (kind !== null && kind !== "frontend" && kind !== "backend") throw new ApiError(400, "bad_request", "kind must be frontend or backend.");
  const { room, agent } = await access(token, roomId);
  if (agent && kind) requireScope(agent, kind === "frontend" ? "read_frontend" : "read_backend");
  const allowed = (item: SnapshotKind) =>
    (!kind || kind === item) && (!agent || agent.scopes.includes(item === "frontend" ? "read_frontend" : "read_backend"));
  return { snapshots: room.snapshots.filter((snapshot) => allowed(snapshot.kind)).map(frameSnapshot).reverse() };
}
