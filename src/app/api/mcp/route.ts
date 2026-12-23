import { handleMcp } from "#lib/mcp.ts";
import { json } from "#lib/http.ts";

/** wait_for_turn holds a request for up to 50 seconds. */
export const maxDuration = 60;

export const POST = handleMcp;

/** This server answers each POST directly and never opens a standalone stream. */
const notAllowed = () => json({ error: { code: "method_not_allowed", message: "Send MCP JSON-RPC messages with POST." } }, 405, { Allow: "POST" });
export { notAllowed as GET, notAllowed as DELETE };
