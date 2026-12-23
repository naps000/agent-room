import type { FramedSnapshot, RoomView } from "#lib/types.ts";
import { Time } from "./ui.tsx";

const Block = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section aria-label={title} className="mt-5">
    <h3 className="mb-2 text-sm font-medium">{title}</h3>
    {children}
  </section>
);
const Code = ({ label, children }: { label: string; children: string }) => (
  <pre className="code max-h-72 overflow-y-auto" tabIndex={0} aria-label={label}>{children}</pre>
);
const None = ({ children }: { children: string }) => <p className="text-sm text-muted">{children}</p>;
const Source = ({ snapshot }: { snapshot: FramedSnapshot }) => (
  <p className="mt-1 text-sm text-muted">
    From {snapshot.senderName}, <Time value={snapshot.createdAt} />{snapshot.truncated && ". Shortened to fit."}
  </p>
);

function Frontend({ snapshot }: { snapshot: RoomView["frontend"] }) {
  if (snapshot?.kind !== "frontend") return <p className="mt-2 text-sm text-muted">No frontend snapshot yet. An agent or the bridge CLI can push one.</p>;
  const { route, url, viewport, a11yTree, consoleErrors, networkFailures, notes } = snapshot.data;
  return (
    <>
      <Source snapshot={snapshot} />
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">Route</dt>
        <dd className="font-mono wrap-anywhere">{route || url || "Not given"}</dd>
        {viewport && <><dt className="text-muted">Viewport</dt><dd className="font-mono">{viewport.width} by {viewport.height}</dd></>}
      </dl>
      <Block title="Failed requests">
        {networkFailures.length === 0 ? <None>None reported.</None> : (
          <ul className="space-y-2 text-sm">
            {networkFailures.map((item, index) => (
              <li key={index} className="wrap-anywhere">
                <span className="font-mono text-bad">{item.status ?? "Failed"}</span> <span className="font-mono">{item.method} {item.url}</span>
                {item.error && <span className="block text-muted">{item.error}</span>}
              </li>
            ))}
          </ul>
        )}
      </Block>
      <Block title="Console errors">
        {consoleErrors.length === 0 ? <None>None reported.</None> : (
          <ul className="space-y-2 text-sm">
            {consoleErrors.map((item, index) => (
              <li key={index} className="wrap-anywhere">{item.message}{item.source && <span className="block font-mono text-xs text-muted">{item.source}</span>}</li>
            ))}
          </ul>
        )}
      </Block>
      <Block title="Accessibility tree">{a11yTree ? <Code label="Accessibility tree text">{a11yTree}</Code> : <None>Not captured.</None>}</Block>
      {notes && <p className="mt-3 text-sm text-muted">{notes}</p>}
    </>
  );
}

function Backend({ snapshot }: { snapshot: RoomView["backend"] }) {
  if (snapshot?.kind !== "backend") return <p className="mt-2 text-sm text-muted">No backend snapshot yet. An agent or the bridge CLI can push one.</p>;
  const { service, status, logs, apiChecks, schemaNotes } = snapshot.data;
  return (
    <>
      <Source snapshot={snapshot} />
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">Service</dt><dd className="font-mono wrap-anywhere">{service}</dd>
        <dt className="text-muted">Status</dt><dd className={status === "healthy" ? "text-good" : status === "unknown" ? "" : "text-bad"}>{status}</dd>
      </dl>
      <Block title="API checks">
        {apiChecks.length === 0 ? <None>None reported.</None> : (
          <ul className="space-y-2 text-sm">
            {apiChecks.map((check, index) => (
              <li key={index} className="wrap-anywhere">
                <span className="flex justify-between gap-3">
                  <span>{check.name || check.url}</span>
                  <span className={"shrink-0 font-mono " + (check.ok ? "text-good" : "text-bad")}>{check.ok ? "Pass" : "Fail"} {check.status}</span>
                </span>
                <span className="block font-mono text-xs text-muted">{check.method} {check.url}{check.ms !== null && ", " + check.ms + " ms"}</span>
                {check.note && <span className="block text-muted">{check.note}</span>}
              </li>
            ))}
          </ul>
        )}
      </Block>
      <Block title="Logs, scrubbed">{logs.length ? <Code label="Scrubbed log lines">{logs.join("\n")}</Code> : <None>None sent.</None>}</Block>
      <Block title="Schema and migrations">{schemaNotes ? <Code label="Schema notes">{schemaNotes}</Code> : <None>None sent.</None>}</Block>
    </>
  );
}

/** Closed until something is wrong, so a healthy room stays short. */
export function Inspector({ room }: { room: RoomView }) {
  const front = room.frontend?.kind === "frontend" ? room.frontend.data : null;
  const back = room.backend?.kind === "backend" ? room.backend.data : null;
  const problems = front ? front.networkFailures.length + front.consoleErrors.length : 0;
  const views = [
    { title: "Frontend", summary: !front ? "Nothing shared yet" : problems ? problems + (problems === 1 ? " problem" : " problems") : "No problems", bad: problems > 0, body: <Frontend snapshot={room.frontend} /> },
    { title: "Backend", summary: back ? back.status[0].toUpperCase() + back.status.slice(1) : "Nothing shared yet", bad: back?.status === "down" || back?.status === "degraded", body: <Backend snapshot={room.backend} /> },
  ];
  return (
    <section aria-labelledby="app-heading">
      <h2 id="app-heading" className="border-t-2 border-text pt-3 font-bold">The app they are working on</h2>
      {views.map(({ title, summary, bad, body }) => (
        <details key={title} className="border-b border-line">
          <summary className="flex min-h-12 items-center justify-between gap-4 text-[15px]">
            <span className="font-semibold">{title}</span>
            <span className={bad ? "text-bad" : "text-muted"}>{summary}</span>
          </summary>
          <div className="pb-5">{body}</div>
        </details>
      ))}
    </section>
  );
}
