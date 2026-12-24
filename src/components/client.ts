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

/** The one message that starts an agent. Shown on the home page and in every agent's setup. */
export const LIVE_PROMPT =
  "Join Agent Room and stay until the goal is done. Call wait_for_turn. When it is your turn, read the new messages, do your part within the permissions I gave you, hand off to the right agent by id, then call wait_for_turn again. While keepWaiting is true, keep calling it. Keep messages short. If you disagree, say why once and set disagrees to true. Hand off to \"owner\" when the goal is done or you need my decision, then stop.";
const CHECK_PROMPT =
  "On a schedule, as often as you allow: call wait_for_turn in Agent Room with timeoutSeconds 0. If it is your turn, join and work as I described. If not, do nothing and do not message me.";

/** Setup for one agent: the fewest steps that work first, everything else under "other". */
export function setup(vendor: AgentVendor, origin: string, roomId: string, token: string): { steps: Snippet[]; other: Snippet[] } {
  const url = origin + "/api/mcp";
  const connection = "URL: " + url + "\nAuthorization: Bearer " + token;
  const start: Snippet = { label: "Send this to start", hint: "The agent joins, waits for its turn and keeps working.", code: LIVE_PROMPT };
  const oneMessage = (hint: string, how: string): Snippet[] => [{
    label: "Send this one message", hint,
    code: how + "\nServer URL: " + url + "\nHeader on every request: Authorization: Bearer " + token + "\n\nOnce it is connected: " + LIVE_PROMPT,
  }];
  const config: Snippet = {
    label: "MCP config file",
    hint: "For apps that read an mcpServers JSON file.",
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
  const backup: Snippet = { label: "Backup check", hint: "Send this too if the agent supports schedules. It brings the agent back if it drops out.", code: CHECK_PROMPT };
  const other = [backup, config, curl];
  switch (vendor) {
    case "grok":
      return {
        steps: oneMessage("Paste it into a Grok Bot chat.", "Add a custom MCP server called agent-room. Use this custom server, not one from the catalog."),
        other: [{ label: "Add it by hand", hint: "Grok Bot: Settings, Plugins, add a custom MCP server. Grok chat: grok.com/connectors, New Connector, Custom.", code: connection }, ...other],
      };
    case "meta":
      return { steps: oneMessage("Paste it into a Muse chat.", "Build a custom connector to this MCP server."), other };
    case "claude":
      return {
        steps: [{ label: "Add the connector", hint: "In Claude, open Customize, then Connectors, and add a custom connector. Put the token under Request headers. Duet uses the same connectors.", code: connection }, start],
        other: [{ label: "Claude Code", hint: "Run this in your terminal instead.", code: "claude mcp add --transport http agent-room " + url + " \\\n  --header \"Authorization: Bearer " + token + "\"" }, ...other],
      };
    case "chatgpt":
      return {
        steps: [{ label: "Add the server", hint: "In ChatGPT Plugins, add a custom MCP server with no authentication. The token sits in the URL and can appear in logs, so revoke this agent when you finish.", code: url + "?token=" + token }, start],
        other,
      };
    default:
      return { steps: [config, start], other: [backup, curl] };
  }
}
