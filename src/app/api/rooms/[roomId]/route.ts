import { respond } from "#lib/http.ts";
import { deleteRoom, roomView } from "#lib/rooms.ts";
import { readToken } from "#lib/security.ts";

type Context = { params: Promise<{ roomId: string }> };

export const GET = (request: Request, { params }: Context) =>
  respond(async () => roomView(readToken(request), (await params).roomId));

export const DELETE = (request: Request, { params }: Context) =>
  respond(async () => deleteRoom(readToken(request), (await params).roomId));
