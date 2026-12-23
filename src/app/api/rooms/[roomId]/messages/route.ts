import { readJson, respond } from "#lib/http.ts";
import { listMessages, postMessage } from "#lib/rooms.ts";
import { readToken } from "#lib/security.ts";

type Context = { params: Promise<{ roomId: string }> };

export const GET = (request: Request, { params }: Context) =>
  respond(async () => {
    const query = new URL(request.url).searchParams;
    return listMessages(readToken(request), (await params).roomId, Number(query.get("after") ?? 0), Number(query.get("limit") ?? 50));
  });

export const POST = (request: Request, { params }: Context) =>
  respond(async () => postMessage(readToken(request), (await params).roomId, await readJson(request)), 201);
