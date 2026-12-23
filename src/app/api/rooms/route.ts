import { clientIp, readJson, respond } from "#lib/http.ts";
import { createRoom } from "#lib/rooms.ts";
import { rateLimit, requireCreateAccess } from "#lib/security.ts";

/** Send X-Create-Key when the server sets AGENT_ROOM_CREATE_KEY. Tokens in this response are shown once. Only their hashes are stored. */
export const POST = (request: Request) =>
  respond(async () => {
    rateLimit("create:" + clientIp(request), 20, 60 * 60 * 1000);
    requireCreateAccess(request.headers.get("x-create-key"));
    return createRoom(await readJson(request));
  }, 201);
