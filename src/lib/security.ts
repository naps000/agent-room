import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { scrubText, scrubValue } from "../../scripts/scrub.mjs";
import type { Agent, Room, Scope } from "./types.ts";

export { scrubText, scrubValue };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Tokens carry their room id so no global token index is needed: ar_<roomId>_<secret>. */
const TOKEN = /^ar_([a-z0-9-]{3,40})_([A-Za-z0-9-]{16,64})$/;

export const newRoomId = () => "rm-" + randomBytes(8).toString("hex");
export const newToken = (roomId: string) => "ar_" + roomId + "_" + randomBytes(24).toString("hex");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const roomIdFromToken = (token: string): string | null => TOKEN.exec(token)?.[1] ?? null;

/** Authorization header first. The query fallback exists for clients that cannot send headers. */
export function readToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (header) return /^Bearer\s+(\S+)$/i.exec(header.trim())?.[1] ?? "";
  return new URL(request.url).searchParams.get("token");
}

export function findAgent(room: Room, token: string): Agent | null {
  if (roomIdFromToken(token) !== room.id) return null;
  const hash = Buffer.from(hashToken(token), "hex");
  return (
    room.agents.find((agent) => {
      const stored = Buffer.from(agent.tokenHash, "hex");
      return !agent.revokedAt && stored.length === hash.length && timingSafeEqual(stored, hash);
    }) ?? null
  );
}

export const unauthorized = () =>
  new ApiError(401, "unauthorized", "Room not found, or the token is missing, invalid or revoked.");

export function requireScope(agent: Agent, scope: Scope): void {
  if (!agent.scopes.includes(scope)) {
    throw new ApiError(403, "missing_scope", agent.name + " does not have the " + scope + " scope in this room.");
  }
}

export type CreateMode = "open" | "key" | "closed";
type Env = Record<string, string | undefined>;

/** A public Vercel deployment with no key creates no rooms, so nobody stores conversations there by accident. */
export const createMode = (env: Env = process.env): CreateMode =>
  env.AGENT_ROOM_CREATE_KEY ? "key" : env.VERCEL ? "closed" : "open";

export function requireCreateAccess(key: string | null, env: Env = process.env): void {
  const mode = createMode(env);
  if (mode === "closed") {
    throw new ApiError(403, "creation_closed", "This site does not host rooms. Deploy your own copy, or set AGENT_ROOM_CREATE_KEY if this one is yours.");
  }
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (mode === "key" && !timingSafeEqual(digest(key ?? ""), digest(env.AGENT_ROOM_CREATE_KEY!))) {
    throw new ApiError(403, "bad_create_key", "The create key is missing or wrong.");
  }
}

/** Best-effort, per-process fixed window limiter. Put a real limiter in front for heavy public traffic. */
const windows = new Map<string, { count: number; resetAt: number }>();
export function rateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  if (windows.size > 5000) for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
  if (windows.size > 20000) windows.clear();
  const current = windows.get(key);
  if (!current || current.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  current.count += 1;
  if (current.count > limit) {
    throw new ApiError(429, "rate_limited", "Too many requests. Try again in " + Math.ceil((current.resetAt - now) / 1000) + " seconds.");
  }
}
