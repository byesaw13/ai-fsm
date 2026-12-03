import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Audit fix T2: every write route a stranger can reach refuses a body past its
// cap with 413 (RFC 7591 registration: 400), including chunked bodies with no
// Content-Length. Fixtures let each route get as far as reading the body.

const ESTIMATE = { id: "e1", status: "sent", account_id: "a1", client_id: "c1" };

vi.mock("@/lib/db", () => ({
  query: vi.fn(async () => []),
  queryOne: vi.fn(async () => ESTIMATE),
  getPool: () => ({ connect: vi.fn(), query: vi.fn(async () => ({ rows: [] })) }),
}));
vi.mock("@/lib/portal/guard", () => ({
  requirePortalClient: vi.fn(async () => ({ client: { id: "c1", account_id: "a1", name: "Jane" } })),
}));
vi.mock("@/lib/portal/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/portal/session")>()),
  isPortalPreview: vi.fn(async () => false),
}));
vi.mock("@/lib/mcp/oauth/config", async (orig) => ({
  ...(await orig<typeof import("@/lib/mcp/oauth/config")>()),
  publicBaseUrl: () => "https://app.example.com",
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { _resetStore } from "@/lib/rate-limit";
import { POST as booking } from "../booking/route";
import { POST as login } from "../v1/auth/login/route";
import { POST as requestAccess } from "../v1/portal/request-access/route";
import { POST as confirm } from "../v1/portal/auth/confirm/route";
import { POST as verifyEmail } from "../v1/portal/auth/verify-email/route";
import { POST as respond } from "../v1/estimates/[id]/respond/route";
import { POST as square } from "../webhooks/square/route";
import { POST as register } from "../oauth/register/route";
import { POST as portalRequest } from "../portal/[clientToken]/request/route";
import { PATCH as portalProfile } from "../portal/[clientToken]/profile/route";
import { POST as portalEstimate } from "../portal/estimates/[token]/route";
import { POST as phoneCheckIn } from "../internal/phone/check-in/route";
import { POST as phoneTexts } from "../internal/phone/texts/route";
import { POST as phoneOutboxReport } from "../internal/phone/outbox/report/route";
import { POST as phoneCalls } from "../internal/phone/calls/route";
import { POST as phoneOutbox } from "../internal/phone/outbox/route";

const KB = 1024;
const PHONE_KEY = "test-phone-key";

/** A body with no Content-Length, streamed in 16 KB chunks. */
function oversized(url: string, bytes: number, headers: Record<string, string> = {}): NextRequest {
  const chunk = new Uint8Array(16 * KB).fill(0x61);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= bytes) return controller.close();
      const n = Math.min(chunk.byteLength, bytes - sent);
      controller.enqueue(chunk.subarray(0, n));
      sent += n;
    },
  });
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    body: stream,
    duplex: "half",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.5", ...headers },
  } as ConstructorParameters<typeof NextRequest>[1]);
}

const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
const phone = { "x-api-key": PHONE_KEY };

type Case = [name: string, cap: number, call: (req: NextRequest) => Promise<Response>, headers?: Record<string, string>, expected?: number];

const CASES: Case[] = [
  ["booking", 64 * KB, (r) => booking(r)],
  ["login", 64 * KB, (r) => login(r)],
  ["portal request-access", 64 * KB, (r) => requestAccess(r)],
  ["portal auth/confirm", 64 * KB, (r) => confirm(r)],
  ["portal auth/verify-email", 64 * KB, (r) => verifyEmail(r)],
  ["estimate respond (json)", 64 * KB, (r) => respond(r)],
  ["estimate respond (form)", 64 * KB, (r) => respond(r), { "content-type": "application/x-www-form-urlencoded" }],
  ["square webhook", 256 * KB, (r) => square(r)],
  ["oauth register", 16 * KB, (r) => register(r), {}, 400],
  ["portal request", 64 * KB, (r) => portalRequest(r, params({ clientToken: "t" }))],
  ["portal profile", 64 * KB, (r) => portalProfile(r, params({ clientToken: "t" }))],
  ["portal estimate", 64 * KB, (r) => portalEstimate(r, params({ token: "t" }))],
  ["phone check-in", 64 * KB, (r) => phoneCheckIn(r), phone],
  ["phone texts", 1024 * KB, (r) => phoneTexts(r), phone],
  ["phone outbox report", 128 * KB, (r) => phoneOutboxReport(r), phone],
  ["phone calls", 128 * KB, (r) => phoneCalls(r), phone],
  ["phone outbox", 64 * KB, (r) => phoneOutbox(r), phone],
];

beforeEach(() => {
  _resetStore();
  vi.stubEnv("PHONE_APP_KEY", PHONE_KEY);
  vi.stubEnv("BOOKING_ACCOUNT_ID", "00000000-0000-0000-0000-000000000002");
});

describe("public write routes cap the request body", () => {
  it.each(CASES)("%s refuses a chunked body one byte past its cap", async (_name, cap, call, headers = {}, expected = 413) => {
    const res = await call(oversized("/x", cap + 1, headers));
    expect(res.status).toBe(expected);
    if (expected === 400) expect(JSON.stringify(await res.json())).toContain("too large");
  });
});

describe("OAuth registration list bounds", () => {
  it.each(["redirect_uris", "grant_types", "response_types", "contacts"])("refuses more than 10 %s before the SDK parses", async (field) => {
    const body = { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], [field]: Array.from({ length: 11 }, (_, i) => `x${i}`) };
    const res = await register(
      new NextRequest("http://localhost/api/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "203.0.113.6" },
        body: JSON.stringify(body),
      }),
    );
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain(`${field} may list at most 10`);
  });
});
