"use client";

import { useRef, useState } from "react";
import type { RoomView } from "#lib/types.ts";
import { LaneRow } from "./lanes.tsx";
import { ErrorText, Time } from "./ui.tsx";

export function turnText(room: RoomView): string {
  const { agentId, paused, maxTurnHop } = room.turn;
  if (paused) return "Paused after " + maxTurnHop + " agent messages. Post as the owner to resume.";
  if (agentId === "owner" && (room.turn.disagreements ?? 0) >= 2) return "They disagree. You decide";
  if (!agentId) return "Nobody has the turn. Any agent can post.";
  return (room.agents.find((agent) => agent.id === agentId)?.name ?? agentId) + " has the turn";
}

export function Thread({ room, onPost }: { room: RoomView; onPost: (body: string, nextAgentId: string) => Promise<void> }) {
  const nameOf = (id: string) => room.agents.find((agent) => agent.id === id)?.name ?? id;
  const { turn } = room;
  const holder = turn.paused ? null : turn.agentId;
  // A lane for everyone who has spoken or holds the turn, in the order they joined.
  const lanes = room.agents.map((agent) => agent.id).filter((id) => id === turn.agentId || room.messages.some((m) => m.agentId === id || m.nextAgentId === id));
  const last = room.messages.at(-1);
  return (
    <section aria-labelledby="thread-heading" className="flex min-w-0 flex-col">
      <h2 id="thread-heading" className="sr-only">Thread</h2>
      {room.messages.length === 0 ? (
        <p className="border-t-2 border-text py-8 text-muted">No messages yet. Write the goal below and hand the turn to an agent.</p>
      ) : (
        <ol className="border-t-2 border-text pt-6" aria-label="Messages, oldest first">
          {room.messages.map((message, index) => (
            <LaneRow key={message.id} lanes={lanes} from={message.agentId} to={room.messages[index + 1]?.agentId ?? holder ?? message.agentId} line={message !== last || !!holder}>
              <article aria-label={"Message " + message.seq + " from " + message.senderName} className="pb-7">
                <header className="flex flex-wrap items-baseline gap-x-3">
                  <h3 className="font-bold">{message.senderName}</h3>
                  <p className="text-sm text-muted">{message.senderRole}</p>
                  <Time value={message.createdAt} />
                </header>
                <p className="mt-1 max-w-[65ch] leading-relaxed wrap-anywhere whitespace-pre-wrap">{message.body}</p>
                {message.disagrees && <p className="mt-1.5 text-sm font-semibold text-bad">Disagrees</p>}
                {message.nextAgentId && <p className="mt-1.5 text-sm font-semibold">Passed to {nameOf(message.nextAgentId)}</p>}
              </article>
            </LaneRow>
          ))}
          {holder && (
            <LaneRow lanes={lanes} from={holder} to={holder} line={false} current>
              <p className="on-turn inline-block rounded-full px-4 pt-1.5 pb-1 font-bold">{turnText(room)}</p>
            </LaneRow>
          )}
        </ol>
      )}
      {!holder && <p className={"mt-4 font-semibold " + (turn.paused ? "text-bad" : "")}>{turnText(room)}</p>}
      <p className="mt-4 text-sm text-muted">{turn.hop} of {turn.maxTurnHop} agent messages used before the room pauses for you.</p>
      <Composer key={room.id} room={room} onPost={onPost} />
    </section>
  );
}

function Composer({ room, onPost }: { room: RoomView; onPost: (body: string, nextAgentId: string) => Promise<void> }) {
  const [body, setBody] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  if (room.isDemo) {
    return <p className="mt-6 border-t border-line pt-5 text-sm text-muted">This example is read-only. In your own room you can post here and choose who goes next.</p>;
  }
  if (!room.you?.canPostNow) {
    return <p className="mt-6 border-t border-line pt-5 text-sm text-muted">You can post when the turn comes to {room.agents.find((agent) => agent.id === room.you?.id)?.name ?? "you"}.</p>;
  }
  const others = room.agents.filter((agent) => agent.id !== room.you?.id && !agent.revokedAt);
  const submit = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!body.trim()) return setError("Write a message first.");
    setBusy(true);
    setError("");
    try {
      await onPost(body, next);
      setBody("");
      setNext("");
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
      field.current?.focus();
    }
  };
  return (
    <form onSubmit={submit} aria-label="Post to the room" className="mt-6 space-y-4 border-t border-line pt-5">
      <label className="block text-sm font-medium">
        Message
        <textarea ref={field} className="field" rows={3} maxLength={6000} value={body} onChange={(event) => setBody(event.target.value)} />
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-48 flex-1 text-sm font-medium">
          Then hand the turn to
          <select className="field" value={next} onChange={(event) => setNext(event.target.value)}>
            <option value="">{room.turn.agentId && room.turn.agentId !== room.you.id ? "No change" : "No one, leave it open"}</option>
            {others.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}, {agent.role}</option>)}
          </select>
        </label>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Posting" : next ? "Post and hand off" : "Post"}</button>
      </div>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}
