#!/usr/bin/env node
// Push a private frontend or backend snapshot into an Agent Room.
// Zero dependencies, Node 20+. Secrets are scrubbed here first, then again by the server.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { scrubValue } from "./scrub.mjs";

const HELP = `agent-room-bridge: push a scrubbed snapshot into an Agent Room

Usage
  agent-room-bridge frontend --url http://localhost:3000/checkout
  agent-room-bridge frontend --json capture.json
  agent-room-bridge backend --service api --log server.log --check http://localhost:4000/health

Environment
  AGENT_ROOM_TOKEN   Agent token (ar_...). Needs write_frontend or write_backend.
  AGENT_ROOM_URL     Room server, for example https://agentroom.tech

Options
  --base <url>       Same as AGENT_ROOM_URL
  --url <url>        Frontend: page to fetch. Reads the HTML only, JavaScript does not run
  --json <file>      Frontend or backend: merge fields from a JSON file, or - for stdin
  --notes <text>     Frontend: how this was captured
  --service <name>   Backend: service name
  --status <value>   Backend: healthy, degraded, down or unknown. Default: based on --check
  --log <file>       Backend: log file, or - for stdin
  --tail <n>         Backend: last n log lines. Default 80
  --check <url>      Backend: GET this URL and record the status. Repeatable
  --schema <file>    Backend: text file with migration or schema notes
  --dry-run          Print the scrubbed payload and send nothing
  --help             Show this help`;

const decode = (/** @type {string} */ text) =>
  text
    .replace(/<[^>]*>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_m, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " })[/** @type {"amp"} */ (name)])
    .replace(/\s+/g, " ")
    .trim();

/** @param {string} attributes @param {string} name */
const attribute = (attributes, name) => {
  const match = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i").exec(attributes);
  return match ? decode(match[1] ?? match[2] ?? match[3] ?? "") : "";
};

/**
 * A rough accessibility outline from server-rendered HTML. For client-rendered
 * pages capture a real tree with Playwright and pass it with --json.
 * @param {string} html
 */
export function outline(html) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|template|svg|noscript)\b[\s\S]*?<\/\1\s*>/gi, "");
  /** @type {Record<string, string>} */
  const landmarks = { header: "banner", nav: "navigation", main: "main", aside: "complementary", footer: "contentinfo", form: "form", dialog: "dialog" };
  const lines = [];
  const tags = /<(h[1-6]|a|button|label)\b([^>]*)>([\s\S]*?)<\/\1\s*>|<(header|nav|main|aside|footer|form|dialog|input|select|textarea|img)\b([^>]*)>/gi;
  for (const match of clean.matchAll(tags)) {
    const tag = (match[1] ?? match[4]).toLowerCase();
    const attributes = match[2] ?? match[5] ?? "";
    const label = attribute(attributes, "aria-label") || decode(match[3] ?? "");
    const quoted = label ? ' "' + label.slice(0, 160) + '"' : "";
    if (landmarks[tag]) lines.push("- " + landmarks[tag] + quoted + ":");
    else if (/^h[1-6]$/.test(tag)) lines.push("  - heading" + quoted + " [level=" + tag[1] + "]");
    else if (tag === "a") lines.push("  - link" + (quoted || " (no accessible name)"));
    else if (tag === "button") lines.push("  - button" + (quoted || " (no accessible name)"));
    else if (tag === "label") lines.push("  - label" + quoted);
    else if (tag === "img") lines.push('  - img "' + attribute(attributes, "alt") + '"');
    else {
      const type = attribute(attributes, "type") || tag;
      if (type === "hidden") continue;
      const name = label || attribute(attributes, "placeholder") || attribute(attributes, "name");
      // Field values are left out on purpose: they are where private data lives.
      lines.push("  - " + type + (name ? ' "' + name + '"' : " (no accessible name)"));
    }
  }
  return { title: decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(clean)?.[1] ?? ""), a11yTree: lines.join("\n") };
}

async function readInput(/** @type {string} */ path) {
  if (path !== "-") return readFile(path, "utf8");
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
  return text;
}

const reason = (/** @type {any} */ error) => String(error?.cause?.code ?? error?.message ?? error);

async function frontend(/** @type {any} */ options) {
  if (!options.url && !options.json) throw new Error("frontend needs --url or --json");
  /** @type {Record<string, unknown>} */
  let data = {};
  if (options.url) {
    const url = new URL(options.url);
    data = { url: url.href, route: url.pathname, networkFailures: [], notes: "Static HTML outline from agent-room-bridge. JavaScript did not run." };
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      Object.assign(data, outline(await response.text()));
      if (!response.ok) data.networkFailures = [{ method: "GET", url: url.href, status: response.status, error: response.statusText }];
    } catch (error) {
      data.networkFailures = [{ method: "GET", url: url.href, error: reason(error) }];
    }
  }
  if (options.json) Object.assign(data, JSON.parse(await readInput(options.json)));
  if (options.notes) data.notes = options.notes;
  return data;
}

async function backend(/** @type {any} */ options) {
  if (!options.log && !options.check && !options.schema && !options.json) throw new Error("backend needs --log, --check, --schema or --json");
  /** @type {Record<string, unknown>} */
  const data = { service: options.service ?? "backend" };
  if (options.log) {
    const tail = Number(options.tail ?? 80);
    if (!Number.isInteger(tail) || tail < 1) throw new Error("--tail must be a positive whole number");
    data.logs = (await readInput(options.log)).trimEnd().split(/\r?\n/).slice(-tail).join("\n");
  }
  if (options.check) {
    const checks = await Promise.all(
      options.check.map(async (/** @type {string} */ url) => {
        const started = Date.now();
        const base = { name: new URL(url).pathname, method: "GET", url };
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
          await response.body?.cancel();
          return { ...base, status: response.status, ok: response.ok, ms: Date.now() - started };
        } catch (error) {
          return { ...base, ok: false, ms: Date.now() - started, note: reason(error) };
        }
      }),
    );
    data.apiChecks = checks;
    const passing = checks.filter((check) => check.ok).length;
    data.status = passing === checks.length ? "healthy" : passing ? "degraded" : "down";
  }
  if (options.schema) data.schemaNotes = await readFile(options.schema, "utf8");
  if (options.json) Object.assign(data, JSON.parse(await readInput(options.json)));
  if (options.status) data.status = options.status;
  return data;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: "string" }, url: { type: "string" }, json: { type: "string" }, notes: { type: "string" },
      service: { type: "string" }, status: { type: "string" }, log: { type: "string" }, tail: { type: "string" },
      check: { type: "string", multiple: true }, schema: { type: "string" },
      "dry-run": { type: "boolean" }, help: { type: "boolean" },
    },
  });
  const kind = positionals[0];
  if (values.help || !kind) return console.log(HELP);
  if (kind !== "frontend" && kind !== "backend") throw new Error("Unknown command: " + kind + ". Use frontend or backend.");

  const data = scrubValue(kind === "frontend" ? await frontend(values) : await backend(values));
  if (values["dry-run"]) return console.log(JSON.stringify({ kind, data }, null, 2));

  const token = process.env.AGENT_ROOM_TOKEN ?? "";
  const roomId = /^ar_([a-z0-9-]{3,40})_/.exec(token)?.[1];
  if (!roomId) throw new Error("Set AGENT_ROOM_TOKEN to an agent token (ar_...).");
  const base = values.base ?? process.env.AGENT_ROOM_URL;
  if (!base) throw new Error("Set AGENT_ROOM_URL or pass --base.");
  const target = new URL("/api/rooms/" + roomId + "/snapshots", base);
  if (target.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)) {
    throw new Error("Refusing to send a token over plain HTTP to " + target.hostname);
  }
  const response = await fetch(target, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ kind, data }),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error?.message ?? "Server answered " + response.status);
  console.log("Pushed " + kind + " snapshot to " + roomId + (result.truncated ? " (shortened to fit)" : ""));
}

if (process.argv[1] && import.meta.url === pathToFileURL(await import("node:fs").then((fs) => fs.realpathSync(process.argv[1]))).href) {
  main().catch((error) => {
    console.error("agent-room-bridge: " + reason(error));
    process.exitCode = 1;
  });
}
