import { describe, expect, it } from "vitest";
import { parseMessage, stripQuoted, type GmailRawMessage } from "../parse";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

function raw(opts: {
  headers?: Record<string, string>;
  text?: string;
  html?: string;
  labels?: string[];
}): GmailRawMessage {
  const headers = {
    From: "Pat Client <Pat@Example.test>",
    To: "Nick <jobs@dovetails.test>, other@example.test",
    Subject: "Hello",
    ...opts.headers,
  };
  const parts = [
    ...(opts.text !== undefined ? [{ mimeType: "text/plain", body: { data: b64(opts.text) } }] : []),
    ...(opts.html !== undefined ? [{ mimeType: "text/html", body: { data: b64(opts.html) } }] : []),
  ];
  return {
    id: "m1",
    threadId: "t1",
    labelIds: opts.labels ?? ["INBOX"],
    internalDate: String(Date.parse("2026-12-01T14:00:00Z")),
    payload: {
      mimeType: "multipart/alternative",
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      parts,
    },
  };
}

describe("stripQuoted", () => {
  it("removes > lines and everything from the 'On ... wrote:' line", () => {
    const text = [
      "Sounds good, Tuesday works.",
      "",
      "On Tue, Dec 1, 2026 at 9:00 AM Nick <nick@dovetails.test> wrote:",
      "> Can you do Tuesday?",
      "> Thanks",
    ].join("\n");
    expect(stripQuoted(text)).toBe("Sounds good, Tuesday works.");
  });

  it("drops stray quoted lines without a wrote: header", () => {
    expect(stripQuoted("Yes\n> old\nThanks")).toBe("Yes\nThanks");
  });
});

describe("parseMessage", () => {
  it("extracts addresses, ids and date", () => {
    const m = parseMessage(raw({ text: "hi", headers: { "Delivered-To": "jobs@dovetails.test" } }));
    expect(m.from).toBe("pat@example.test");
    expect(m.to).toEqual(["jobs@dovetails.test", "other@example.test"]);
    expect(m.deliveredTo).toBe("jobs@dovetails.test");
    expect(m.threadId).toBe("t1");
    expect(m.messageId).toBe("m1");
    expect(m.date.toISOString()).toBe("2026-12-01T14:00:00.000Z");
    expect(m.subject).toBe("Hello");
    expect(m.text).toBe("hi");
    expect(m.bulk).toBe(false);
    expect(m.automated).toBe(false);
  });

  it("List-Unsubscribe marks bulk", () => {
    expect(parseMessage(raw({ text: "x", headers: { "List-Unsubscribe": "<mailto:u@x.test>" } })).bulk).toBe(true);
  });

  it("noreply and no-reply senders are bulk", () => {
    expect(parseMessage(raw({ text: "x", headers: { From: "noreply@shop.test" } })).bulk).toBe(true);
    expect(parseMessage(raw({ text: "x", headers: { From: "No-Reply <no-reply@shop.test>" } })).bulk).toBe(true);
  });

  it("X-Dovetails-Automated: 1 marks automated", () => {
    expect(parseMessage(raw({ text: "x", headers: { "X-Dovetails-Automated": "1" } })).automated).toBe(true);
  });

  it("html-only mail becomes plain text without tags", () => {
    const m = parseMessage(raw({ html: "<div>Hello <b>there</b></div><p>Second&nbsp;line</p>" }));
    expect(m.text).not.toMatch(/[<>]/);
    expect(m.text).toContain("Hello there");
    expect(m.text).toContain("Second line");
  });

  it("prefers text/plain and strips the quoted reply", () => {
    const m = parseMessage(raw({ text: "Reply\n> quoted", html: "<p>html</p>" }));
    expect(m.text).toBe("Reply");
  });

  it("cuts the body to 1000 characters", () => {
    expect(parseMessage(raw({ text: "a".repeat(5000) })).text).toHaveLength(1000);
  });
});
