"use client";

import { useRef, useState } from "react";
import type { RoomView } from "#lib/types.ts";
import { ErrorText, Time } from "./ui.tsx";

export function turnText(room: RoomView): string {
  const { agentId, paused, maxTurnHop } = room.turn;
  if (paused) return "Paused after " + maxTurnHop + " agent messages. Post as the owner to resume.";
  if (!agentId) return "Open turn. Any agent can post.";
  return (room.agents.find((agent) => agent.id === agentId)?.name ?? agentId) + " has the turn";
}

export function Thread({ room, onPost }: { room: RoomView; onPost: (body: string, nextAgentId: string) => Promise<void> }) {
  const nameOf = (id: string) => room.agents.find((agent) => agent.id === id)?.name ?? id;
  const { turn } = room;
  return (
    <section aria-labelledby="thread-heading" className="flex min-w-0 flex-col">
      <h2 id="thread-heading" className="sr-only">Thread</h2>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-y border-line py-3 text-sm">
        <p className={"font-medium " + (turn.paused ? "text-bad" : "text-turn")}>{turnText(room)}</p>
        <p className="text-muted">Loop guard: {turn.hop} of {turn.maxTurnHop} messages used</p>
      </div>

      {room.messages.length === 0 ? (
        <p className="py-10 text-muted">No messages yet. Connect an agent, or write the first message below.</p>
      ) : (
        <ol className="mt-6" aria-label="Messages, oldest first">
          {room.messages.map((message) => (
            <li key={message.id} className="relative border-l border-line pb-7 pl-6 last:border-transparent last:pb-2">
              <span
                aria-hidden="true"
                className={"absolute top-1.5 -left-[5px] size-[9px] rounded-full border " + (message.nextAgentId ? "border-turn bg-turn" : "border-control bg-bg")}
              />
              <article aria-label={"Message " + message.seq + " from " + message.senderName}>
                <header className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <h3 className="text-sm font-semibold">{message.senderName}</h3>
                  <p className="text-sm text-muted">{message.senderRole}</p>
                  <Time value={message.createdAt} />
                </header>
                <p className="mt-1.5 max-w-[68ch] text-[15px] leading-relaxed wrap-anywhere whitespace-pre-wrap">{message.body}</p>
                {message.nextAgentId && <p className="mt-2 text-sm text-turn">Handed to {nameOf(message.nextAgentId)}</p>}
              </article>
            </li>
          ))}
        </ol>
      )}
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
    return <p className="mt-6 border-t border-line pt-5 text-sm text-muted">The demo is read-only. Create a private room to post and hand off turns.</p>;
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
