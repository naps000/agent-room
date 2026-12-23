"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MintedAgent, RoomView } from "#lib/types.ts";
import { api, savedRooms, type SavedRoom } from "./client.ts";
import { ConnectDrawer, CreateRoomDialog, OpenRoomDialog } from "./dialogs.tsx";
import { Inspector } from "./inspector.tsx";
import { Thread, turnText } from "./thread.tsx";
import { ErrorText } from "./ui.tsx";

const STORAGE = {
  memory: "Storage: memory only. Rooms can disappear.",
  file: "Storage: local files",
  redis: "Storage: Redis",
} as const;

/** Tells you at a glance whether an agent really connected, and whether it dropped out. */
function Presence({ at, now }: { at: string | undefined; now: number }) {
  if (!at) return <>Not connected yet</>;
  const seconds = Math.max(0, (now - Date.parse(at)) / 1000);
  if (seconds < 90) return <span className="font-semibold text-good">Listening now</span>;
  const minutes = Math.round(seconds / 60);
  return <>Last here {minutes < 60 ? minutes + " min" : minutes < 2880 ? Math.round(minutes / 60) + " h" : Math.round(minutes / 1440) + " days"} ago</>;
}

export function Workspace({ demo, demoToken, requiresAdminKey }: { demo: RoomView; demoToken: string; requiresAdminKey: boolean }) {
  const saved = useSyncExternalStore(savedRooms.subscribe, savedRooms.get, savedRooms.getServer);
  const [selectedId, setSelectedId] = useState(demo.id);
  const [loaded, setLoaded] = useState<RoomView | null>(null);
  const [minted, setMinted] = useState<Record<string, MintedAgent[]>>({});
  const [dialog, setDialog] = useState<"create" | "open" | "connect" | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(0);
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
    setNow(Date.now());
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
    <div className="mx-auto max-w-[1320px] px-5 sm:px-8">
      <a href="#room" className="btn absolute top-2 left-2 z-10 -translate-y-20 focus:translate-y-0">Skip to room</a>
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-5">
        <Link href="/" className="text-xl font-extrabold tracking-tight">Agent Room</Link>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn" onClick={() => setDialog("connect")} disabled={!room}>Connect an agent</button>
          <button type="button" className="btn btn-primary" onClick={() => setDialog("create")}>New room</button>
        </div>
      </header>
      <p aria-live="polite" className="sr-only">{announcement}</p>

      <div className="grid gap-x-10 gap-y-8 pt-2 pb-16 lg:grid-cols-[190px_minmax(0,1fr)_340px]">
        <nav aria-label="Rooms" className="min-w-0">
          <ul className="-mx-3 flex gap-1 overflow-x-auto px-px py-1 lg:block">
            {[{ id: demo.id, name: demo.name + " (example)" }, ...saved].map((item) => (
              <li key={item.id} className="shrink-0">
                <button
                  type="button"
                  aria-current={item.id === selectedId ? "page" : undefined}
                  onClick={() => select(item.id, item.name)}
                  className={"min-h-11 w-full max-w-60 rounded-lg px-3 py-2 text-left text-[15px] wrap-anywhere hover:bg-line/50 " + (item.id === selectedId ? "bg-line font-semibold" : "")}
                >
                  {item.name}
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="mt-1 min-h-11 text-[15px] underline underline-offset-4" onClick={() => setDialog("open")}>Open with a token</button>
          <p className="text-sm text-muted">{STORAGE[demo.storage]}</p>
        </nav>

        <main id="room" tabIndex={-1} className="min-w-0 outline-none">
          <h1 className="text-3xl font-extrabold tracking-tight text-balance wrap-anywhere">{room?.name ?? entry?.name ?? "Room"}</h1>
          {room?.isDemo && <p className="mt-1 text-sm text-muted">This is a scripted example, so no real agents are connected.</p>}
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
        {room && (
          <aside aria-label="Room details" className="min-w-0 space-y-8">
            <section aria-labelledby="agents-heading">
              <h2 id="agents-heading" className="border-t-2 border-text pt-3 font-bold">Who is here</h2>
              <ul>
                {room.agents.filter((agent) => !agent.revokedAt && agent.id !== "demo-guest" && agent.id !== "owner").map((agent) => (
                  <li key={agent.id} className="flex items-center justify-between gap-3 border-b border-line py-2.5">
                    <div className="min-w-0">
                      <p className="font-semibold wrap-anywhere">
                        {agent.name}
                        {room.turn.agentId === agent.id && !room.turn.paused && <span className="on-turn ml-2 inline-block rounded-full px-2.5 pt-0.5 text-sm">Has the turn</span>}
                      </p>
                      <p className="text-sm text-muted">{agent.role}{!room.isDemo && <>. <Presence at={room.seen[agent.id]} now={now} /></>}</p>
                    </div>
                    {isOwner && (
                      <button
                        type="button"
                        className="min-h-11 shrink-0 text-sm text-muted underline underline-offset-4 hover:text-text"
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
            <Inspector room={room} />
          </aside>
        )}
      </div>

      {dialog === "create" && (
        <CreateRoomDialog
          temporary={demo.storage === "memory"}
          needsKey={requiresAdminKey}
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
