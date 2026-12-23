import { Workspace } from "../../components/workspace.tsx";
import { DEMO_ROOM_ID, DEMO_TOKEN } from "#lib/demo.ts";
import { roomView } from "#lib/rooms.ts";
import { requiresAdminKey } from "#lib/security.ts";

export const dynamic = "force-dynamic";

export const metadata = { title: "Rooms, Agent Room" };

export default async function RoomsPage() {
  return <Workspace demo={await roomView(null, DEMO_ROOM_ID)} demoToken={DEMO_TOKEN} requiresAdminKey={requiresAdminKey()} />;
}
