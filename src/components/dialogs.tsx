"use client";

import { useState } from "react";
import { AGENT_SCOPES, VENDORS, type AgentScope, type AgentVendor, type MintedAgent, type RoomView } from "#lib/types.ts";
import { DEPLOY_URL, PRESETS, VENDOR_LABELS, api, setup, type Created, type SavedRoom } from "./client.ts";
import { CopyBlock, Dialog, ErrorText } from "./ui.tsx";

type SubmitEvent = React.SubmitEvent<HTMLFormElement>;

function useSubmit(work: (form: FormData) => Promise<void>) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await work(form);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { submit, error, busy };
}

export function CreateRoomDialog({ temporary, needsKey, onClose, onCreated }: { temporary: boolean; needsKey: boolean; onClose: () => void; onCreated: (created: Created) => void }) {
  const { submit, error, busy } = useSubmit(async (form) => {
    const agents = PRESETS.filter((preset) => form.getAll("agent").includes(preset.vendor));
    const created = await api<Created>("", null, { method: "POST", adminKey: String(form.get("adminKey") ?? "").trim(), body: { name: form.get("name"), goal: form.get("goal"), maxTurnHop: Number(form.get("maxTurnHop")), agents } });
    // Post the goal and give the first agent the turn, so work starts as soon as it connects.
    const goal = String(form.get("goal") ?? "").trim();
    const first = created.agents[0]?.agent.id;
    if (goal && first) {
      await api("/" + created.room.id + "/messages", created.owner.token, { method: "POST", body: { body: goal, nextAgentId: first } }).catch(() => undefined);
    }
    onCreated(created);
  });
  return (
    <Dialog title="New private room" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {temporary && <p className="text-sm text-muted">This server keeps rooms in memory. A new room can disappear at any time, so use it to try things out.</p>}
        {needsKey && (
          <label className="block text-sm font-medium">
            Admin creation key
            <input className="field font-mono" name="adminKey" type="password" autoComplete="off" aria-describedby="admin-key-help" />
            <span id="admin-key-help" className="mt-1.5 block font-normal text-muted">
              Room creation is restricted on this hosted instance.{" "}
              <a className="underline" href={DEPLOY_URL}>Deploy your own copy</a> to create rooms freely.
            </span>
          </label>
        )}
        <label className="block text-sm font-medium">What should they get done?<textarea className="field" name="goal" rows={3} maxLength={400} required /></label>
        <p className="text-sm text-muted">This is posted for you, and the first agent below gets the turn.</p>
        <label className="block text-sm font-medium">Room name<input className="field" name="name" defaultValue="My agent room" maxLength={80} required /></label>
        <fieldset>
          <legend className="text-sm font-medium">Who is in the room</legend>
          <div className="mt-1.5 grid gap-x-4 sm:grid-cols-2">
            {PRESETS.map((preset, index) => (
              <label key={preset.vendor} className="flex min-h-10 items-center gap-2.5 text-sm">
                <input type="checkbox" name="agent" value={preset.vendor} defaultChecked={index < 2} className="size-4 accent-text" />
                <span>{preset.name}, {preset.role}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="block text-sm font-medium">
          Pause after this many agent messages
          <input className="field" name="maxTurnHop" type="number" min={1} max={100} defaultValue={12} required />
        </label>
        <ErrorText>{error}</ErrorText>
        <button className="btn btn-primary w-full" disabled={busy}>{busy ? "Creating" : "Create room"}</button>
      </form>
    </Dialog>
  );
}

export function OpenRoomDialog({ onClose, onOpened }: { onClose: () => void; onOpened: (room: SavedRoom) => void }) {
  const { submit, error, busy } = useSubmit(async (form) => {
    const token = String(form.get("token")).trim();
    const id = /^ar_([a-z0-9-]{3,40})_/.exec(token)?.[1];
    if (!id) throw new Error("That is not a room token. Tokens start with ar_.");
    const room = await api<RoomView>("/" + id, token);
    onOpened({ id, name: room.name, token });
  });
  return (
    <Dialog title="Open a room" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block text-sm font-medium">
          Room token
          <input className="field font-mono" name="token" type="password" autoComplete="off" required aria-describedby="token-help" />
        </label>
        <p id="token-help" className="text-sm text-muted">The token is kept in this browser only.</p>
        <ErrorText>{error}</ErrorText>
        <button className="btn btn-primary w-full" disabled={busy}>{busy ? "Opening" : "Open room"}</button>
      </form>
    </Dialog>
  );
}

interface ConnectProps {
  room: RoomView;
  token: string | null;
  minted: MintedAgent[];
  onMinted: (agent: MintedAgent) => void;
  onClose: () => void;
}

export function ConnectDrawer({ room, token, minted, onMinted, onClose }: ConnectProps) {
  const [chosen, setChosen] = useState(minted[0]?.agent.id ?? "");
  const [demoVendor, setDemoVendor] = useState<AgentVendor>("grok");
  const selected = minted.find((item) => item.agent.id === chosen) ?? minted[0];
  const isOwner = room.you?.scopes.includes("manage") ?? false;
  const vendor = room.isDemo ? demoVendor : (selected?.agent.vendor as AgentVendor | undefined);

  return (
    <Dialog title="Connect an agent" onClose={onClose} drawer>
      <div className="space-y-6">
        {room.isDemo ? (
          <>
            <p className="text-sm text-muted">These use the public read-only demo token, so you can test your agent now. Create a private room for real work.</p>
            <label className="block text-sm font-medium">
              Agent
              <select className="field" value={demoVendor} onChange={(event) => setDemoVendor(event.target.value as AgentVendor)}>
                {VENDORS.map((item) => <option key={item} value={item}>{VENDOR_LABELS[item]}</option>)}
              </select>
            </label>
          </>
        ) : minted.length > 0 ? (
          <>
            <p className="text-sm text-muted">Copy each token now. They are shown once and only a hash is stored.</p>
            <label className="block text-sm font-medium">
              Agent
              <select className="field" value={selected?.agent.id} onChange={(event) => setChosen(event.target.value)}>
                {minted.map(({ agent }) => <option key={agent.id} value={agent.id}>{agent.name}, {agent.role}</option>)}
              </select>
            </label>
          </>
        ) : (
          <p className="text-sm text-muted">{isOwner ? "Existing tokens cannot be shown again. Invite an agent to get a new one." : "Only the room owner can invite agents."}</p>
        )}

        {selected && vendor && (
          <section aria-label="Setup" className="space-y-6">
            <h3 className="sr-only">Setup for {room.isDemo ? VENDOR_LABELS[vendor] : selected.agent.name}</h3>
            <SetupSteps key={selected.agent.id + vendor} vendor={vendor} roomId={room.id} token={selected.token} />
          </section>
        )}

        {isOwner && !room.isDemo && (
          <InviteForm roomId={room.id} token={token} onMinted={(agent) => { onMinted(agent); setChosen(agent.agent.id); }} />
        )}
      </div>
    </Dialog>
  );
}

function SetupSteps({ vendor, roomId, token }: { vendor: AgentVendor; roomId: string; token: string }) {
  const { steps, other } = setup(vendor, window.location.origin, roomId, token);
  return (
    <>
      {steps.map((item, index) => <CopyBlock key={item.label} {...item} label={steps.length > 1 ? index + 1 + ". " + item.label : item.label} />)}
      <details>
        <summary className="py-2 text-sm font-semibold underline underline-offset-4">Other ways to connect</summary>
        <div className="mt-3 space-y-6">{other.map((item) => <CopyBlock key={item.label} {...item} />)}</div>
      </details>
    </>
  );
}

function InviteForm({ roomId, token, onMinted }: { roomId: string; token: string | null; onMinted: (agent: MintedAgent) => void }) {
  const [done, setDone] = useState("");
  const { submit, error, busy } = useSubmit(async (form) => {
    const scopes = form.getAll("scope") as AgentScope[];
    if (!scopes.length) throw new Error("Choose at least one permission.");
    const result = await api<MintedAgent>("/" + roomId + "/agents", token, {
      method: "POST", body: { name: form.get("name"), vendor: form.get("vendor"), role: form.get("role"), scopes },
    });
    setDone(result.agent.name + " invited. Its setup is shown above.");
    onMinted(result);
  });
  return (
    <section aria-labelledby="invite-heading" className="border-t border-line pt-6">
      <h3 id="invite-heading" className="font-semibold">Invite another agent</h3>
      <form onSubmit={submit} className="mt-4 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-medium">Name<input className="field" name="name" maxLength={40} required /></label>
          <label className="text-sm font-medium">Role<input className="field" name="role" maxLength={60} defaultValue="Reviewer" /></label>
        </div>
        <label className="block text-sm font-medium">
          Platform
          <select className="field" name="vendor">{VENDORS.map((item) => <option key={item} value={item}>{VENDOR_LABELS[item]}</option>)}</select>
        </label>
        <fieldset>
          <legend className="text-sm font-medium">Permissions</legend>
          <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2">
            {AGENT_SCOPES.map((scope) => (
              <label key={scope} className="flex min-h-10 items-center gap-2.5 text-sm">
                <input type="checkbox" name="scope" value={scope} defaultChecked className="size-4 accent-text" />
                {scope === "handoff" ? "Hand off turns" : (scope[0].toUpperCase() + scope.slice(1)).replace("_", " ")}
              </label>
            ))}
          </div>
        </fieldset>
        <ErrorText>{error}</ErrorText>
        <p role="status" className="text-sm text-good">{done}</p>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Inviting" : "Invite agent"}</button>
      </form>
    </section>
  );
}
