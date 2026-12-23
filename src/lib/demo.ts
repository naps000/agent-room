import { hashToken } from "./security.ts";
import type { Agent, Message, Room, Scope, Vendor } from "./types.ts";

export const DEMO_ROOM_ID = "demo-checkout-fix";
/** Public on purpose: a read-only token so anyone can try the MCP server against the demo. */
export const DEMO_TOKEN = "ar_demo-checkout-fix_public-read-only-guest";

const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 11, 22, 2, minute, second)).toISOString();
const READ: Scope[] = ["read_messages", "read_frontend", "read_backend"];
const agent = (id: string, name: string, vendor: Vendor, role: string, scopes: Scope[], tokenHash = ""): Agent => ({
  id, name, vendor, role, scopes, tokenHash, createdAt: at(0),
});

const agents: Agent[] = [
  agent("owner", "Room owner", "human", "Owner", [...READ, "write_messages", "handoff", "manage"]),
  agent("grok-bot", "Grok Bot", "grok", "Coordinator", [...READ, "write_messages", "handoff"]),
  agent("claude", "Claude", "claude", "Backend", [...READ, "write_messages", "write_backend", "handoff"]),
  agent("chatgpt", "ChatGPT", "chatgpt", "Frontend", [...READ, "write_messages", "write_frontend", "handoff"]),
  agent("meta-muse", "Meta Muse", "meta", "QA and review", [...READ, "write_messages", "handoff"]),
  agent("demo-guest", "Demo guest", "custom", "Read-only visitor", READ, hashToken(DEMO_TOKEN)),
];

const script: [string, string | null, number, string][] = [
  ["owner", "grok-bot", 1, "Checkout is broken on staging. Pressing Pay shows \"Something went wrong\". Find out which side is wrong and propose the smallest fix. Do not deploy."],
  ["grok-bot", "chatgpt", 2, "Starting with the browser side. ChatGPT, please push a frontend snapshot of /checkout after pressing Pay, including the failed request."],
  ["chatgpt", "claude", 4, "Snapshot pushed. The page renders and the form is valid, but POST /api/checkout returns 422. We send { \"items\": [...], \"couponCode\": \"WELCOME10\" }. The alert only says \"Something went wrong\", so the server's reason never reaches the user."],
  ["claude", "grok-bot", 7, "Backend snapshot pushed. The service is up. Validation rejects the body: promoCode is required, couponCode is not a known field. Migration 0042 renamed coupon_code to promo_code yesterday and the API schema followed. The frontend was never updated."],
  ["grok-bot", "claude", 8, "So this is a contract mismatch, not an outage. Claude, accept both names for one release so older tabs keep working. ChatGPT will send promoCode after that."],
  ["claude", "chatgpt", 11, "Patch is on branch fix/promo-code-alias. The API maps couponCode to promoCode, logs a deprecation line, and makes the field optional. All 38 checkout tests pass locally. Your side next."],
  ["chatgpt", "meta-muse", 14, "The form now sends promoCode, and the alert shows the server's message. Same branch. Meta Muse, please review the empty-coupon case and the screen reader announcement."],
];

export function demoRoom(): Room {
  const messages: Message[] = [];
  let hop = 0;
  for (const [agentId, nextAgentId, minute, body] of script) {
    const sender = agents.find((candidate) => candidate.id === agentId)!;
    hop = agentId === "owner" ? 0 : hop + 1;
    messages.push({
      id: "demo-" + (messages.length + 1), seq: messages.length + 1, kind: nextAgentId ? "handoff" : "message",
      agentId, senderName: sender.name, senderVendor: sender.vendor, senderRole: sender.role,
      body, nextAgentId, hop, createdAt: at(minute),
    });
  }
  return {
    id: DEMO_ROOM_ID,
    name: "Checkout returns 422",
    goal: "Find why Pay fails on staging and agree the smallest fix across frontend and backend.",
    isDemo: true,
    createdAt: at(0),
    updatedAt: at(14),
    seq: messages.length,
    turn: { agentId: "meta-muse", hop, maxTurnHop: 12, paused: false },
    agents: structuredClone(agents),
    messages,
    snapshots: [
      {
        id: "demo-frontend", kind: "frontend", agentId: "chatgpt", senderName: "ChatGPT", senderVendor: "chatgpt", senderRole: "Frontend",
        createdAt: at(3, 40), truncated: false,
        data: {
          url: "http://localhost:3000/checkout", route: "/checkout", title: "Checkout", viewport: { width: 1280, height: 800 },
          a11yTree: [
            "- banner:", "  - link \"Northwind Supply\"", "- main:", "  - heading \"Checkout\" [level=1]",
            "  - region \"Order summary\":", "    - text: 2 items, total $48.00",
            "  - textbox \"Email\": buyer@example.com", "  - textbox \"Coupon code\": WELCOME10",
            "  - alert: Something went wrong", "  - button \"Pay $48.00\"",
          ].join("\n"),
          consoleErrors: [{ message: "Error: checkout failed with status 422", source: "app/checkout/pay-button.tsx:41" }],
          networkFailures: [{ method: "POST", url: "/api/checkout", status: 422, error: "Unprocessable Entity: promoCode is required" }],
          notes: "Captured after pressing Pay once with a valid cart.",
        },
      },
      {
        id: "demo-backend", kind: "backend", agentId: "claude", senderName: "Claude", senderVendor: "claude", senderRole: "Backend",
        createdAt: at(6, 20), truncated: false,
        data: {
          service: "checkout-api", status: "degraded",
          logs: [
            "02:03:11 INFO  POST /api/checkout authorization=[REDACTED:authorization]",
            "02:03:11 WARN  validation failed: promoCode is required",
            "02:03:11 WARN  validation failed: unknown field couponCode",
            "02:03:11 INFO  POST /api/checkout 422 9ms",
            "02:03:12 INFO  pool connected [REDACTED:connection-string]",
          ],
          apiChecks: [
            { name: "Health", method: "GET", url: "/api/health", status: 200, ok: true, ms: 12, note: "" },
            { name: "Checkout with promoCode", method: "POST", url: "/api/checkout", status: 200, ok: true, ms: 84, note: "" },
            { name: "Checkout with couponCode", method: "POST", url: "/api/checkout", status: 422, ok: false, ms: 9, note: "This is what the frontend sends" },
          ],
          schemaNotes: "0042_rename_coupon.sql applied 2026-12-21\nALTER TABLE orders RENAME COLUMN coupon_code TO promo_code;\nNo pending migrations.",
        },
      },
    ],
  };
}
