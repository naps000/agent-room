import { json } from "#lib/http.ts";
import { requiresAdminKey } from "#lib/security.ts";

export const dynamic = "force-dynamic";

/** Public, safe flag only. The admin key itself is never exposed. */
export const GET = () => json({ requiresAdminKey: requiresAdminKey() });
