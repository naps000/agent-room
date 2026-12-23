import { clientIp, readJson, respond } from "#lib/http.ts";
import { createRoom } from "#lib/rooms.ts";
import { rateLimit, requireCreateAccess } from "#lib/security.ts";

/** Send X-Admin-Key (or adminKey in the JSON body) when the server sets AGENT_ROOM_ADMIN_KEY. Tokens in this response are shown once. Only their hashes are stored. */
export const POST = (request: Request) =>
  respond(async () => {
    rateLimit("create:" + clientIp(request), 20, 60 * 60 * 1000);
    const body = await readJson(request);
    const bodyKey = body && typeof body === "object" && typeof (body as { adminKey?: unknown }).adminKey === "string"
      ? ((body as { adminKey: string }).adminKey)
      : null;
    requireCreateAccess(request.headers.get("x-admin-key") ?? bodyKey);
    return createRoom(body);
  }, 201);
