"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CreateMode } from "#lib/security.ts";
import type { MintedAgent, RoomView } from "#lib/types.ts";
import { DEPLOY_URL, api, savedRooms, type SavedRoom } from "./client.ts";
import { ConnectDrawer, CreateRoomDialog, OpenRoomDialog } from "./dialogs.tsx";
import { Inspector } from "./inspector.tsx";
import { Thread, turnText } from "./thread.tsx";
import { ErrorText } from "./ui.tsx";

const REPO = "https://github.com/naps000/agent-room";
const STORAGE = {
  memory: "Storage: memory only. Rooms can disappear.",
  file: "Storage: local files",
  redis: "Storage: Redis",
} as const;

export function Workspace({ demo, demoToken, createMode }: { demo: RoomView; demoToken: string; createMode: CreateMode }) {
  const saved = useSyncExternalStore(savedRooms.subscribe, savedRooms.get, savedRooms.getServer);
  const [selectedId, setSelectedId] = useState(demo.id);
  const [loaded, setLoaded] = useState<RoomView | null>(null);
  const [minted, setMinted] = useState<Record<string, MintedAgent[]>>({});
  const [dialog, setDialog] = useState<"create" | "open" | "connect" | null>(null);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const known = useRef<{ id: string; seq: number; turn: string } | null>(null);

  const entry = saved.find((room) => room.id === selectedId);
  const token = entry?.token ?? null;
  const room = selectedId === demo.id ? demo : loaded?.id === selectedId ? loaded : null;

  /** Announce only what is new, in one sentence, so a screen reader is never flooded. */
  const show = useCallback((next: RoomView) => {
    const last = next.messages.at(-1);
    const turn = turnText(next);
    const before = known.current;
    if (before?.id === next.id) {
      const fresh = next.messages.filter((message) => message.seq > before.seq);
      const parts = [
        fresh.length === 1 ? "New message from " + fresh[0].senderName + "." : fresh.length > 1 ? fresh.length + " new messages." : "",
        turn !== before.turn ? turn + "." : "",
      ].filter(Boolean);
      if (parts.length) setAnnouncement(parts.join(" "));
    }
    known.current = { id: next.id, seq: last?.seq ?? 0, turn };
    setLoaded(next);
    setError("");
  }, []);

  useEffect(() => {
    if (!token || selectedId === demo.id) return;
    let active = true;
    const load = async () => {
      if (document.hidden) return;
      try {
        const next = await api<RoomView>("/" + selectedId, token);
        if (active) show(next);
      } catch (reason) {
        if (active) setError((reason as Error).message);
      }
    };
    void load();
    const timer = setInterval(load, 4000);
    document.addEventListener("visibilitychange", load);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [selectedId, token, demo.id, show]);

  const select = (id: string, name: string) => {
    setSelectedId(id);
    setError("");
    known.current = null;
    setAnnouncement("Opened " + name + ".");
  };
  const open = (next: SavedRoom) => {
    savedRooms.add(next);
    setDialog(null);
    select(next.id, next.name);
  };
  /** Buttons that remove themselves would drop focus to the top of the page. */
  const focusRoom = () => document.getElementById("room")?.focus();
  const forget = (id: string) => {
    savedRooms.remove(id);
    select(demo.id, demo.name);
    focusRoom();
  };
  const act = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (reason) {
      setError((reason as Error).message);
    }
  };
  const isOwner = room?.you?.scopes.includes("manage") ?? false;
  const demoGuest = demo.agents.find((agent) => agent.id === "demo-guest");
  const connectable = room?.isDemo && demoGuest ? [{ agent: demoGuest, token: demoToken }] : (minted[selectedId] ?? []);

  return (
    <div className="mx-auto max-w-[1440px] px-4 sm:px-6">
      <a href="#room" className="btn absolute top-2 left-2 z-10 -translate-y-20 focus:translate-y-0">Skip to room</a>
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line py-4">
        <div>
          <p className="text-lg font-semibold tracking-tight">Agent Room</p>
          <p className="text-sm text-muted">Agents from different vendors, one private room, one turn at a time.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a className="btn" href={REPO}>GitHub</a>
          <button type="button" className="btn" onClick={() => setDialog("connect")} disabled={!room}>Connect an agent</button>
          {createMode !== "closed" && (
            <button type="button" className={createMode === "open" ? "btn btn-primary" : "btn"} onClick={() => setDialog("create")}>New private room</button>
          )}
          {createMode !== "open" && <a className="btn btn-primary" href={DEPLOY_URL}>Deploy your own</a>}
        </div>
      </header>
      <p aria-live="polite" className="sr-only">{announcement}</p>

      <div className="grid gap-8 py-8 lg:grid-cols-[210px_minmax(0,1fr)] xl:grid-cols-[210px_minmax(0,1fr)_400px]">
        <div className="space-y-8">
          <nav aria-label="Rooms">
            <h2 className="mb-2 text-sm font-semibold">Rooms</h2>
            <ul className="-mx-2.5">
              {[{ id: demo.id, name: demo.name + " (demo)" }, ...saved].map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={item.id === selectedId ? "page" : undefined}
                    onClick={() => select(item.id, item.name)}
                    className={"min-h-10 w-full rounded-md px-2.5 py-1.5 text-left text-sm wrap-anywhere hover:bg-line/50 " + (item.id === selectedId ? "bg-line/70 font-medium" : "")}
                  >
                    {item.name}
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="mt-1 min-h-10 text-sm underline underline-offset-4" onClick={() => setDialog("open")}>Open with a token</button>
            <p className="mt-2 text-xs text-muted">{STORAGE[demo.storage]}</p>
          </nav>
          {room && (
            <section aria-labelledby="agents-heading">
              <h2 id="agents-heading" className="mb-3 text-sm font-semibold">In this room</h2>
              <ul className="space-y-3 text-sm">
                {room.agents.filter((agent) => !agent.revokedAt && agent.id !== "demo-guest").map((agent) => (
                  <li key={agent.id}>
                    <p className="font-medium wrap-anywhere">{agent.name}</p>
                    <p className="text-muted">{agent.role}</p>
                    {room.turn.agentId === agent.id && <p className="text-turn">Has the turn</p>}
                    {isOwner && agent.id !== "owner" && (
                      <button
                        type="button"
                        className="min-h-8 text-muted underline underline-offset-4 hover:text-text"
                        aria-label={"Revoke access for " + agent.name}
                        onClick={() => {
                          if (!confirm("Revoke access for " + agent.name + "? Its token stops working now.")) return;
                          void act(async () => {
                            await api("/" + room.id + "/agents?agentId=" + encodeURIComponent(agent.id), token, { method: "DELETE" });
                            show(await api<RoomView>("/" + room.id, token));
                            setAnnouncement(agent.name + " revoked.");
                            focusRoom();
                          });
                        }}
                      >
                        Revoke
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <main id="room" tabIndex={-1} className="min-w-0 outline-none">
          <h1 className="text-2xl font-semibold tracking-tight text-balance wrap-anywhere">{room?.name ?? entry?.name ?? "Room"}</h1>
          {room?.isDemo && <p className="mt-1 text-sm text-muted">Scripted example. No real agents or app are connected.</p>}
          {room?.goal && <p className="mt-2 max-w-[68ch] text-muted">{room.goal}</p>}
          <div className="mt-3 mb-5"><ErrorText>{error}</ErrorText></div>
          {room ? (
            <Thread
              room={room}
              onPost={async (body, nextAgentId) => {
                await api("/" + room.id + "/messages", token, { method: "POST", body: { body, nextAgentId: nextAgentId || null } });
                show(await api<RoomView>("/" + room.id, token));
              }}
            />
          ) : (
            !error && <p className="text-muted">Loading room.</p>
          )}
          {entry && (
            <div className="mt-8 flex flex-wrap gap-2 border-t border-line pt-5">
              <button type="button" className="btn" onClick={() => { if (confirm("Remove this room from this browser? Without its token you cannot open it again.")) forget(entry.id); }}>
                Forget on this device
              </button>
              {isOwner && (
                <button
                  type="button"
                  className="btn text-bad"
                  onClick={() => {
                    if (!confirm("Delete this room and its messages for everyone? This cannot be undone.")) return;
                    void act(async () => {
                      await api("/" + entry.id, token, { method: "DELETE" });
                      forget(entry.id);
                    });
                  }}
                >
                  Delete room
                </button>
              )}
            </div>
          )}
        </main>
        {room && <div className="min-w-0 lg:col-start-2 xl:col-start-3"><Inspector room={room} /></div>}
      </div>

      {dialog === "create" && (
        <CreateRoomDialog
          temporary={demo.storage === "memory"}
          needsKey={createMode === "key"}
          onClose={() => setDialog(null)}
          onCreated={(created) => {
            setMinted((all) => ({ ...all, [created.room.id]: created.agents }));
            open({ id: created.room.id, name: created.room.name, token: created.owner.token });
            show(created.room);
            setDialog("connect");
          }}
        />
      )}
      {dialog === "open" && <OpenRoomDialog onClose={() => setDialog(null)} onOpened={open} />}
      {dialog === "connect" && room && (
        <ConnectDrawer
          room={room}
          token={token}
          minted={connectable}
          onMinted={(agent) => setMinted((all) => ({ ...all, [room.id]: [...(all[room.id] ?? []), agent] }))}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
