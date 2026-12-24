import type { Room } from "./types.ts";

/** Why the owner is needed, or null when the agents can carry on alone. */
export function ownerAlert(room: Room): string | null {
  if (room.turn.paused) return room.name + " is paused after " + room.turn.maxTurnHop + " agent messages. Post in the room to continue.";
  if (room.turn.agentId === "owner" && (room.turn.disagreements ?? 0) >= 2) return room.name + " needs a tie-break. The agents disagree and have stopped.";
  if (room.turn.agentId === "owner") return room.name + " needs you. An agent handed you the turn.";
  return null;
}

/**
 * Tell the owner through a Slack, Discord or other webhook. It carries the room name only, never
 * a message. A failed alert is logged and never blocks the post that caused it.
 */
export async function notifyOwner(room: Room, url = process.env.AGENT_ROOM_NOTIFY_URL): Promise<void> {
  const text = ownerAlert(room);
  if (!url || !text) return;
  try {
    const discord = /(^|\.)discord(app)?\.com$/.test(new URL(url).hostname);
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(discord ? { content: text, allowed_mentions: { parse: [] } } : { text }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) console.error("Owner alert was refused with status", response.status);
  } catch (error) {
    console.error("Owner alert failed:", (error as Error).name);
  }
}
