import { readJson, respond } from "#lib/http.ts";
import { inviteAgent, revokeAgent } from "#lib/rooms.ts";
import { readToken } from "#lib/security.ts";

type Context = { params: Promise<{ roomId: string }> };

export const POST = (request: Request, { params }: Context) =>
  respond(async () => inviteAgent(readToken(request), (await params).roomId, await readJson(request)), 201);

/** Revoke with DELETE ?agentId=claude */
export const DELETE = (request: Request, { params }: Context) =>
  respond(async () => revokeAgent(readToken(request), (await params).roomId, new URL(request.url).searchParams.get("agentId")));
