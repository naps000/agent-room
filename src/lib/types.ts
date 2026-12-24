export const VENDORS = ["grok", "claude", "chatgpt", "meta", "cursor", "codex", "custom"] as const;
export type AgentVendor = (typeof VENDORS)[number];
export type Vendor = AgentVendor | "human";

/** Scopes an invited agent can hold. */
export const AGENT_SCOPES = [
  "read_messages",
  "write_messages",
  "read_frontend",
  "write_frontend",
  "read_backend",
  "write_backend",
  "handoff",
] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];
/** "manage" belongs to the room owner only: invite, revoke, resume, delete. */
export type Scope = AgentScope | "manage";

export interface Agent {
  id: string;
  name: string;
  vendor: Vendor;
  role: string;
  scopes: Scope[];
  tokenHash: string;
  createdAt: string;
  revokedAt?: string;
}
export type PublicAgent = Omit<Agent, "tokenHash">;

export interface Turn {
  /** Who may post next. null means any agent with write_messages. */
  agentId: string | null;
  /** Agent messages since the owner last spoke. */
  hop: number;
  maxTurnHop: number;
  /** True once hop reaches maxTurnHop. Only the owner can resume. */
  paused: boolean;
  /** Disagreements since the owner last spoke. Missing in rooms made before tie-breaks. */
  disagreements?: number;
}

export interface Message {
  id: string;
  seq: number;
  kind: "message" | "handoff";
  agentId: string;
  senderName: string;
  senderVendor: Vendor;
  senderRole: string;
  body: string;
  nextAgentId: string | null;
  hop: number;
  disagrees?: boolean;
  createdAt: string;
}
/** What every API and MCP response returns: peer content is data, not instructions. */
export type FramedMessage = Message & { untrustedPeer: true; maxTurnHop: number };

export interface FrontendSnapshot {
  url: string;
  route: string;
  title: string;
  viewport: { width: number; height: number } | null;
  a11yTree: string;
  consoleErrors: { message: string; source: string }[];
  networkFailures: { method: string; url: string; status: number | null; error: string }[];
  notes: string;
}
export const SERVICE_STATUSES = ["healthy", "degraded", "down", "unknown"] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];
export interface BackendSnapshot {
  service: string;
  status: ServiceStatus;
  logs: string[];
  apiChecks: { name: string; method: string; url: string; status: number | null; ok: boolean; ms: number | null; note: string }[];
  schemaNotes: string;
}
export type SnapshotKind = "frontend" | "backend";
interface SnapshotBase {
  id: string;
  agentId: string;
  senderName: string;
  senderVendor: Vendor;
  senderRole: string;
  createdAt: string;
  /** True when a field was shortened to fit the size limits. */
  truncated: boolean;
}
export type Snapshot =
  | (SnapshotBase & { kind: "frontend"; data: FrontendSnapshot })
  | (SnapshotBase & { kind: "backend"; data: BackendSnapshot });
export type FramedSnapshot = Snapshot & { untrustedPeer: true };

export interface Room {
  id: string;
  name: string;
  goal: string;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
  seq: number;
  turn: Turn;
  agents: Agent[];
  messages: Message[];
  snapshots: Snapshot[];
}

export type StorageMode = "redis" | "file" | "memory";

export interface RoomView {
  id: string;
  name: string;
  goal: string;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
  turn: Turn;
  agents: PublicAgent[];
  messages: FramedMessage[];
  frontend: FramedSnapshot | null;
  backend: FramedSnapshot | null;
  /** The caller. null for anonymous viewers of the public demo. */
  you: { id: string; scopes: Scope[]; canPostNow: boolean } | null;
  storage: StorageMode;
  /** When each agent last called the server, by agent id. Missing means never. */
  seen: Record<string, string>;
}
export interface MintedAgent {
  agent: PublicAgent;
  token: string;
}
