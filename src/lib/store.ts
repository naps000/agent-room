import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { accessSync, constants, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { ApiError } from "./security.ts";
import type { Room, StorageMode } from "./types.ts";

export interface RoomStore {
  readonly mode: StorageMode;
  get(id: string): Promise<Room | null>;
  /** Changes on every write. Lets a waiting agent poll without loading the whole room. */
  version(id: string): Promise<string | null>;
  create(room: Room): Promise<void>;
  /** Atomic read-modify-write. A throw inside the mutator aborts without saving. */
  update<T>(id: string, mutate: (room: Room) => T): Promise<T | null>;
  delete(id: string): Promise<void>;
  /** Presence is kept apart from the room, so noting it never wakes agents that wait for a change. */
  touch(id: string, agentId: string): Promise<void>;
  seen(id: string): Promise<Record<string, string>>;
}

const MAX_MEMORY_ROOMS = 100;
const MAX_ROOM_BYTES = 700_000;
const ROOM_TTL_SECONDS = 60 * 60 * 24 * 30;
const ROOM_ID = /^[a-z0-9-]{3,40}$/;

/** Keep one room small enough for any backend by dropping its oldest history first. */
function serialize(room: Room): string {
  let json = JSON.stringify(room);
  while (Buffer.byteLength(json) > MAX_ROOM_BYTES && (room.messages.length > 1 || room.snapshots.length > 2)) {
    if (room.messages.length > 1) room.messages.splice(0, Math.ceil(room.messages.length / 10));
    if (room.snapshots.length > 2) room.snapshots.shift();
    json = JSON.stringify(room);
  }
  return json;
}

/** Presence for single-process stores. It is only useful while fresh, so it is never written to disk. */
class LocalPresence {
  private rooms = new Map<string, Record<string, string>>();
  async touch(id: string, agentId: string) {
    this.rooms.set(id, { ...this.rooms.get(id), [agentId]: new Date().toISOString() });
    if (this.rooms.size > 1000) this.rooms.delete(this.rooms.keys().next().value!);
  }
  async seen(id: string) {
    return this.rooms.get(id) ?? {};
  }
}

export class MemoryStore extends LocalPresence implements RoomStore {
  readonly mode = "memory" as const;
  private data = new Map<string, string>();
  private read(id: string) {
    const json = this.data.get(id);
    return json ? (JSON.parse(json) as Room) : null;
  }
  async get(id: string) {
    return this.read(id);
  }
  async version(id: string) {
    return this.data.get(id) ?? null;
  }
  async create(room: Room) {
    this.data.set(room.id, serialize(room));
    if (this.data.size > MAX_MEMORY_ROOMS) this.data.delete(this.data.keys().next().value!);
  }
  async update<T>(id: string, mutate: (room: Room) => T) {
    // No await between read and write: that gap would let two posts both win a turn.
    const room = this.read(id);
    if (!room) return null;
    const result = mutate(room);
    // Re-insert so eviction removes the least recently active room.
    this.data.delete(id);
    this.data.set(id, serialize(room));
    return result;
  }
  async delete(id: string) {
    this.data.delete(id);
  }
}

/** One JSON file per room. Safe for a single Node process, which is what dev and self-hosting use. */
export class FileStore extends LocalPresence implements RoomStore {
  readonly mode = "file" as const;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly dir: string;
  constructor(dir: string) {
    super();
    this.dir = dir;
  }
  private path(id: string) {
    if (!ROOM_ID.test(id)) throw new ApiError(400, "bad_room_id", "Invalid room id.");
    return join(this.dir, id + ".json");
  }
  private lock<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async write(room: Room) {
    const path = this.path(room.id);
    const temp = path + "." + randomUUID() + ".tmp";
    await mkdir(this.dir, { recursive: true });
    await writeFile(temp, serialize(room), { mode: 0o600 });
    await rename(temp, path);
  }
  async get(id: string) {
    try {
      return JSON.parse(await readFile(this.path(id), "utf8")) as Room;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async version(id: string) {
    try {
      // Every write renames a new file into place, so the inode and time identify it.
      const { ino, mtimeMs } = await stat(this.path(id));
      return ino + ":" + mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  create(room: Room) {
    return this.lock(() => this.write(room));
  }
  update<T>(id: string, mutate: (room: Room) => T) {
    return this.lock(async () => {
      const room = await this.get(id);
      if (!room) return null;
      const result = mutate(room);
      await this.write(room);
      return result;
    });
  }
  delete(id: string) {
    return this.lock(() => rm(this.path(id), { force: true }));
  }
}

/** Compare-and-set on a version field, so concurrent serverless instances never lose a write. */
const CAS_SCRIPT =
  "local v = redis.call('HGET', KEYS[1], 'v') " +
  "if (v or '') ~= ARGV[1] then return 0 end " +
  "redis.call('HSET', KEYS[1], 'v', ARGV[2], 'd', ARGV[3]) " +
  "redis.call('EXPIRE', KEYS[1], ARGV[4]) return 1";

export class RedisStore implements RoomStore {
  readonly mode = "redis" as const;
  private readonly url: string;
  private readonly token: string;
  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }
  private async command(args: string[]): Promise<unknown> {
    const response = await fetch(this.url, {
      method: "POST",
      headers: { Authorization: "Bearer " + this.token, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const payload = (await response.json().catch(() => ({}))) as { result?: unknown; error?: string };
    if (!response.ok || payload.error) {
      console.error("Redis command failed", response.status, args[0], payload.error);
      throw new ApiError(503, "storage_unavailable", "Room storage is unavailable. Try again shortly.");
    }
    return payload.result;
  }
  private key(id: string) {
    return "agent-room:" + id;
  }
  private async load(id: string) {
    const [version, data] = (await this.command(["HMGET", this.key(id), "v", "d"])) as (string | null)[];
    return version && data ? { version: String(version), room: JSON.parse(data) as Room } : null;
  }
  private async save(expected: string, room: Room) {
    const result = await this.command([
      "EVAL", CAS_SCRIPT, "1", this.key(room.id), expected, randomUUID(), serialize(room), String(ROOM_TTL_SECONDS),
    ]);
    return Number(result) === 1;
  }
  async get(id: string) {
    return (await this.load(id))?.room ?? null;
  }
  async version(id: string) {
    const version = await this.command(["HGET", this.key(id), "v"]);
    return version ? String(version) : null;
  }
  async create(room: Room) {
    if (!(await this.save("", room))) throw new ApiError(409, "conflict", "Room already exists.");
  }
  async update<T>(id: string, mutate: (room: Room) => T) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const current = await this.load(id);
      if (!current) return null;
      const result = mutate(current.room);
      if (await this.save(current.version, current.room)) return result;
      await new Promise((done) => setTimeout(done, 20 + Math.random() * 60 * (attempt + 1)));
    }
    throw new ApiError(409, "conflict", "The room is busy. Read the latest state and retry.");
  }
  async delete(id: string) {
    await this.command(["DEL", this.key(id), this.key(id) + ":seen"]);
  }
  async touch(id: string, agentId: string) {
    const key = this.key(id) + ":seen";
    await this.command(["EVAL", "redis.call('HSET', KEYS[1], ARGV[1], ARGV[2]) return redis.call('EXPIRE', KEYS[1], ARGV[3])",
      "1", key, agentId, new Date().toISOString(), String(ROOM_TTL_SECONDS)]);
  }
  async seen(id: string) {
    const flat = ((await this.command(["HGETALL", this.key(id) + ":seen"])) ?? []) as string[];
    const result: Record<string, string> = {};
    for (let i = 0; i + 1 < flat.length; i += 2) result[flat[i]] = flat[i + 1];
    return result;
  }
}

function writableDir(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function createStore(env: Record<string, string | undefined> = process.env): RoomStore {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return new RedisStore(url, token);
  if (!env.VERCEL && env.AGENT_ROOM_STORE !== "memory") {
    const dir = resolve(/* turbopackIgnore: true */ env.AGENT_ROOM_DATA_DIR || "room-data");
    if (writableDir(dir)) return new FileStore(dir);
  }
  return new MemoryStore();
}

const shared = globalThis as typeof globalThis & { __agentRoomStore?: RoomStore };
export const getStore = (): RoomStore => (shared.__agentRoomStore ??= createStore());
