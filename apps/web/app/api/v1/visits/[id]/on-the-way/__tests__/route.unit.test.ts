import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const session = { userId: "user-1", accountId: "acct-1", role: "owner" as const, traceId: "t" };

const m = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  send: vi.fn(),
  logOutboundSms: vi.fn(),
}));

vi.mock("@/lib/auth/middleware", () => ({
  withAuth: (h: Function) => (req: NextRequest) => h(req, session),
}));
vi.mock("@/lib/db", () => ({ query: m.query, queryOne: m.queryOne }));
vi.mock("@/lib/sms/gateway", () => ({ isSmsGatewayConfigured: () => true, sendSmsViaGateway: m.send }));
vi.mock("@/lib/sms/outbound", () => ({ logOutboundSms: m.logOutboundSms }));

import { POST } from "../route";

describe("POST /api/v1/visits/:id/on-the-way", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.queryOne.mockResolvedValue({
      id: "v1", job_id: "j1", job_title: "Deck", property_address: "1 Elm", client_id: "c1",
      phone: "+16035550142", sms_consent: true, preferred_contact: "sms", tech_name: "Nick", on_the_way_sent_at: null,
    });
    m.query.mockResolvedValue([{ id: "v1" }]);
    m.send.mockResolvedValue({ ok: true, messageId: "gw-1" });
  });

  it("logs the templated text as automated, so it never counts as the owner answering", async () => {
    await POST(new NextRequest("http://localhost/api/v1/visits/v1/on-the-way", { method: "POST" }));
    expect(m.logOutboundSms).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "c1", isAutomated: true }),
    );
  });
});
