import { readJson, respond } from "#lib/http.ts";
import { listSnapshots, pushSnapshot } from "#lib/rooms.ts";
import { ApiError, readToken } from "#lib/security.ts";

type Context = { params: Promise<{ roomId: string }> };

export const GET = (request: Request, { params }: Context) =>
  respond(async () => listSnapshots(readToken(request), (await params).roomId, new URL(request.url).searchParams.get("kind")));

/** Body: { "kind": "frontend" | "backend", "data": { ... } } */
export const POST = (request: Request, { params }: Context) =>
  respond(async () => {
    const body = (await readJson(request)) as { kind?: unknown; data?: unknown } | null;
    if (!body || typeof body !== "object") throw new ApiError(400, "bad_request", "body must be a JSON object.");
    return pushSnapshot(readToken(request), (await params).roomId, body.kind, body.data);
  }, 201);
