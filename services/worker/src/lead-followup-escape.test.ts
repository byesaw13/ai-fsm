import { describe, it, expect } from "vitest";
import { leadFollowupHtml } from "./lead-followup.js";

// Audit fix T3: the public booking name went into the owner's email unescaped.
describe("leadFollowupHtml", () => {
  it("shows a booking name containing a link as plain text", () => {
    const html = leadFollowupHtml({
      id: "l1",
      account_id: "a1",
      name: `<a href="https://evil.example">Jane</a>`,
      hours_pending: 30,
      owner_email: "owner@example.com",
    });
    expect(html).not.toContain(`<a href="https://evil.example">`);
    expect(html).toContain("<strong>&lt;a href=&quot;https://evil.example&quot;&gt;Jane&lt;/a&gt;</strong>");
  });
});
