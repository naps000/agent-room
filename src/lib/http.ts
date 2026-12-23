import { ApiError } from "./security.ts";

export const MAX_REQUEST_BYTES = 256_000;

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });

export async function readJson(request: Request): Promise<unknown> {
  const tooLarge = () => new ApiError(413, "too_large", "Request body is limited to " + MAX_REQUEST_BYTES / 1000 + " KB.");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST_BYTES) throw tooLarge();
  const raw = await request.text();
  if (Buffer.byteLength(raw) > MAX_REQUEST_BYTES) throw tooLarge();
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, "bad_json", "Request body must be valid JSON.");
  }
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  console.error("Unhandled API error", error);
  return new ApiError(500, "internal_error", "Something failed on the server. Check the server logs.");
}

/** Run a REST handler and turn every failure into { error: { code, message } }. */
export async function respond(work: () => Promise<unknown>, status = 200): Promise<Response> {
  try {
    return json(await work(), status);
  } catch (error) {
    const { status: code, code: name, message } = toApiError(error);
    return json({ error: { code: name, message } }, code, code === 401 ? { "WWW-Authenticate": "Bearer" } : {});
  }
}

export const clientIp = (request: Request) =>
  request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
