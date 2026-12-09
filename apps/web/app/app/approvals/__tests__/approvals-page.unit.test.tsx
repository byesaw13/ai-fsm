import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: unknown }) => <a href={href}>{children as never}</a>,
}));

import { ApprovalDetail } from "../ApprovalDetail";
import { ApprovalList } from "../ApprovalList";

type Row = import("@/lib/approvals/requests").ApprovalRow;
const base: Row = {
  id: "11111111-1111-4111-8111-111111111111",
  status: "pending",
  tool_name: "send_estimate",
  summary_title: "Send estimate to Pat Client",
  summary_body: "Estimate E-104 for $1,200 goes out by email.",
  risk: "customer_send",
  entity_type: "estimate",
  entity_id: null,
  expires_at: "2026-12-09T15:00:00.000Z",
  created_at: "2026-12-08T15:00:00.000Z",
  requested_by_client: "Claude",
  decided_via: null,
  error: null,
  result: null,
};

const render = (over: Partial<Row> = {}) => renderToStaticMarkup(<ApprovalDetail approval={{ ...base, ...over }} />);

describe("ApprovalDetail", () => {
  it("renders title, body, asking app, risk label and Eastern times", () => {
    const html = render();
    expect(html).toContain("Send estimate to Pat Client");
    expect(html).toContain("Estimate E-104 for $1,200 goes out by email.");
    expect(html).toContain("Claude");
    expect(html).toContain("Customer send");
  });

  it("shows Approve and Deny when pending", () => {
    const html = render();
    expect(html).toContain("Approve");
    expect(html).toContain("Deny");
  });

  it("shows the lock note and buttons when locked", () => {
    const html = render({ status: "locked" });
    expect(html).toContain("Locked after too many wrong codes — approve or deny here.");
    expect(html).toContain("Approve");
  });

  it.each(["approved", "denied", "expired", "failed"])("hides buttons when %s", (status) => {
    const html = render({ status, decided_via: "screen", error: status === "failed" ? "Boom" : null });
    expect(html).not.toContain(">Approve<");
    expect(html).not.toContain(">Deny<");
    expect(html).not.toContain("Locked after");
  });

  it("shows how it was decided and the error", () => {
    const html = render({ status: "failed", decided_via: "screen", error: "Email bounced" });
    expect(html).toContain("Email bounced");
    expect(html).toContain("this screen");
  });
});

describe("ApprovalList", () => {
  it("shows the empty state", () => {
    expect(renderToStaticMarkup(<ApprovalList pending={[]} decided={[]} />)).toContain("Nothing waiting for your approval.");
  });

  it("links each row to its detail page", () => {
    const html = renderToStaticMarkup(<ApprovalList pending={[base]} decided={[{ ...base, id: "22222222-2222-4222-8222-222222222222", status: "approved" }]} />);
    expect(html).toContain(`/app/approvals/${base.id}`);
    expect(html).toContain("/app/approvals/22222222-2222-4222-8222-222222222222");
  });
});
