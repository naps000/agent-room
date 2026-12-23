import { clientIp, readJson, respond } from "#lib/http.ts";
import { createRoom } from "#lib/rooms.ts";
import { rateLimit } from "#lib/security.ts";

/** Tokens in this response are shown once. Only their hashes are stored. */
export const POST = (request: Request) =>
  respond(async () => {
    rateLimit("create:" + clientIp(request), 20, 60 * 60 * 1000);
    return createRoom(await readJson(request));
  }, 201);
