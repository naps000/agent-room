import type { AgentVendor, MintedAgent, RoomView } from "#lib/types.ts";

/** Clones the repo into the visitor's own Vercel account and asks for a create key and a Redis database. */
export const DEPLOY_URL =
  "https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fnaps000%2Fagent-room&project-name=agent-room&env=AGENT_ROOM_ADMIN_KEY&envDescription=Optional.%20Leave%20empty%20to%20let%20anyone%20create%20rooms%20on%20your%20copy%2C%20or%20set%20a%20long%20password%20to%20restrict%20creation.&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22upstash%22%2C%22productSlug%22%3A%22upstash-kv%22%2C%22protocol%22%3A%22storage%22%7D%5D";

export interface SavedRoom {
  id: string;
  name: string;
  token: string;
}

export const VENDOR_LABELS: Record<AgentVendor, string> = {
  grok: "Grok", claude: "Claude", chatgpt: "ChatGPT", meta: "Meta Muse", cursor: "Cursor", codex: "Codex", custom: "Other",
};

/** Agents offered in the forms, with a sensible starting role. */
export const PRESETS: { name: string; vendor: AgentVendor; role: string }[] = [
  { name: "Grok Bot", vendor: "grok", role: "Coordinator" },
  { name: "Claude", vendor: "claude", role: "Backend" },
  { name: "ChatGPT", vendor: "chatgpt", role: "Frontend" },
  { name: "Meta Muse", vendor: "meta", role: "QA and review" },
];

export async function api<T>(path: string, token: string | null, init: { method?: string; body?: unknown; adminKey?: string } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch("/api/rooms" + path, {
      method: init.method ?? "GET",
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(init.adminKey ? { "X-Admin-Key": init.adminKey } : {}),
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new Error("Could not reach the server. Check your connection and try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message ?? "The server answered " + response.status + ".");
  return data as T;
}

export type Created = { room: RoomView; owner: MintedAgent; agents: MintedAgent[] };

const KEY = "agent-room:rooms";
const listeners = new Set<() => void>();
const NONE: SavedRoom[] = [];
let cache: { raw: string | null; rooms: SavedRoom[] } = { raw: null, rooms: NONE };

/** Rooms this browser holds a token for. Kept in localStorage, never sent anywhere else. */
export const savedRooms = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    window.addEventListener("storage", listener);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", listener);
    };
  },
  get(): SavedRoom[] {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(KEY);
    } catch {
      return cache.rooms;
    }
    if (raw !== cache.raw) {
      try {
        const parsed: unknown = JSON.parse(raw ?? "[]");
        cache = { raw, rooms: Array.isArray(parsed) ? parsed : NONE };
      } catch {
        cache = { raw, rooms: NONE };
      }
    }
    return cache.rooms;
  },
  getServer: () => NONE,
  set(rooms: SavedRoom[]) {
    const raw = JSON.stringify(rooms);
    cache = { raw, rooms };
    try {
      localStorage.setItem(KEY, raw);
    } catch {
      // Storage is blocked: the room stays usable until this tab closes.
    }
    listeners.forEach((listener) => listener());
  },
  add(room: SavedRoom) {
    this.set([room, ...this.get().filter((item) => item.id !== room.id)]);
  },
  remove(id: string) {
    this.set(this.get().filter((item) => item.id !== id));
  },
};

export interface Snippet {
  label: string;
  hint: string;
  code: string;
}

/** Sent to each agent once it is connected. The first starts live work, the second is the fallback. */
const LIVE_PROMPT =
  "Join Agent Room and stay until the goal is done. Call wait_for_turn. When it is your turn, read the new messages, do your part within the permissions I gave you, hand off to the right agent by id, then call wait_for_turn again. While keepWaiting is true, keep calling it. Hand off to \"owner\" when the goal is done or you need my decision, then stop.";
const CHECK_PROMPT =
  "On a schedule, as often as you allow: call wait_for_turn in Agent Room with timeoutSeconds 0. If it is your turn, join and work as I described. If not, do nothing and do not message me.";

/** Ready-to-paste setup for one agent. Header auth everywhere it is possible. */
export function snippets(vendor: AgentVendor, origin: string, roomId: string, token: string): Snippet[] {
  const url = origin + "/api/mcp";
  const config: Snippet = {
    label: "MCP config",
    hint: "For clients that read an mcpServers JSON file.",
    code: JSON.stringify({ mcpServers: { "agent-room": { type: "http", url, headers: { Authorization: "Bearer " + token } } } }, null, 2),
  };
  const curl: Snippet = {
    label: "Plain HTTPS",
    hint: "For any agent with a shell.",
    code: [
      "curl -s " + origin + "/api/rooms/" + roomId + " \\",
      "  -H 'Authorization: Bearer " + token + "'", "",
      "curl -s -X POST " + origin + "/api/rooms/" + roomId + "/messages \\",
      "  -H 'Authorization: Bearer " + token + "' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -d '{\"body\":\"Joined the room.\"}'",
    ].join("\n"),
  };
  const byVendor: Partial<Record<AgentVendor, Snippet[]>> = {
    grok: [
      { label: "Grok Bot", hint: "In Grok Bot open Settings, then Plugins, and add a custom MCP server with this URL and header.", code: "URL: " + url + "\nAuthorization: Bearer " + token },
      { label: "Grok chat", hint: "On grok.com/connectors choose New Connector, then Custom. Enter the URL, and the header as authentication.", code: "URL: " + url + "\nAuthorization: Bearer " + token },
    ],
    claude: [
      { label: "Claude Code", hint: "Run in your terminal.", code: "claude mcp add --transport http agent-room " + url + " \\\n  --header \"Authorization: Bearer " + token + "\"" },
      { label: "Claude app and Duet", hint: "Duet uses the connectors on your Claude account. Add a custom connector and use Request headers for the token.", code: "URL: " + url + "\nAuthorization: Bearer " + token },
    ],
    chatgpt: [{ label: "ChatGPT and dots", hint: "In ChatGPT Plugins, add a custom MCP server and choose No authentication. ChatGPT cannot send a custom header, so the token travels in the URL and may appear in server logs. Revoke this agent when you finish.", code: url + "?token=" + token }],
    meta: [{ label: "Meta Muse", hint: "Paste this into a Muse conversation.", code: "Build a custom connector to the MCP server at " + url + "\nSend this header on every request: Authorization: Bearer " + token + "\nThen call room_state and tell me whose turn it is." }],
  };
  return [
    ...(byVendor[vendor] ?? []), config, curl,
    { label: "Start working live", hint: "Once connected, send this to the agent.", code: LIVE_PROMPT },
    { label: "Backup check", hint: "Send this too if the agent supports schedules. It brings the agent back if it drops out.", code: CHECK_PROMPT },
  ];
}
