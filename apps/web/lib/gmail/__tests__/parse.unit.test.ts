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

  it("cuts a Gmail attribution wrapped over two lines", () => {
    const text = [
      "Tuesday is fine.",
      "",
      "On Tue, Dec 1, 2026 at 9:00 AM Nick Garon <nicolasgaron@mydovetails.com>",
      "wrote:",
      "Can you do Tuesday?",
    ].join("\n");
    expect(stripQuoted(text)).toBe("Tuesday is fine.");
  });

  it("cuts an Outlook -----Original Message----- block", () => {
    const text = ["Thanks, see you then.", "", "-----Original Message-----", "From: Nick", "Old text"].join("\n");
    expect(stripQuoted(text)).toBe("Thanks, see you then.");
  });

  it("cuts an Outlook From:/Sent: header block", () => {
    const text = [
      "Works for me.",
      "",
      "From: Nick Garon <nicolasgaron@mydovetails.com>",
      "Sent: Tuesday, December 1, 2026 9:00 AM",
      "To: Pat <pat@example.test>",
      "Subject: Deck",
      "Old text",
    ].join("\n");
    expect(stripQuoted(text)).toBe("Works for me.");
  });

  it("cuts a From: block whose Date: line comes within four lines", () => {
    const text = ["Ok.", "From: Nick <n@x.test>", "To: Pat <p@x.test>", "Cc: a@x.test", "Date: Dec 1", "Old"].join("\n");
    expect(stripQuoted(text)).toBe("Ok.");
  });

  it("keeps a From: line that is not a quoted header", () => {
    expect(stripQuoted("From: the back porch, the step is loose.\nCan you look?")).toBe(
      "From: the back porch, the step is loose.\nCan you look?",
    );
  });
});

describe("parseMessage", () => {
  it("extracts addresses, ids and date", () => {
    const m = parseMessage(raw({ text: "hi", headers: { "Delivered-To": "jobs@dovetails.test" } }));
    expect(m.from).toBe("pat@example.test");
    expect(m.to).toEqual(["jobs@dovetails.test", "other@example.test"]);
    expect(m.deliveredTo).toEqual(["jobs@dovetails.test"]);
    expect(m.cc).toEqual([]);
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

  it("Precedence bulk/list marks bulk, other values do not", () => {
    expect(parseMessage(raw({ text: "x", headers: { Precedence: "bulk" } })).bulk).toBe(true);
    expect(parseMessage(raw({ text: "x", headers: { Precedence: "List" } })).bulk).toBe(true);
    expect(parseMessage(raw({ text: "x", headers: { Precedence: "first-class" } })).bulk).toBe(false);
  });

  it("collects Cc and every Delivered-To header", () => {
    const r = raw({ text: "x", headers: { Cc: "A <a@x.test>, b@x.test" } });
    r.payload!.headers!.push(
      { name: "Delivered-To", value: "one@x.test" },
      { name: "Delivered-To", value: "two@x.test" },
    );
    const m = parseMessage(r);
    expect(m.cc).toEqual(["a@x.test", "b@x.test"]);
    expect(m.deliveredTo).toEqual(["one@x.test", "two@x.test"]);
  });

  it("decodes with the part charset and strips NUL bytes", () => {
    const r = raw({});
    r.payload!.parts = [
      {
        mimeType: "text/plain",
        headers: [{ name: "Content-Type", value: 'text/plain; charset="iso-8859-1"' }],
        body: { data: Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x00, 0x21]).toString("base64url") },
      },
    ];
    expect(parseMessage(r).text).toBe("café!");
  });

  it("noreply and no-reply senders are bulk", () => {
    expect(parseMessage(raw({ text: "x", headers: { From: "noreply@shop.test" } })).bulk).toBe(true);
    expect(parseMessage(raw({ text: "x", headers: { From: "No-Reply <no-reply@shop.test>" } })).bulk).toBe(true);
  });

  it.each([
    "donotreply@shop.test",
    "do-not-reply@shop.test",
    "no_reply@shop.test",
    "noreply-billing@shop.test",
    "notifications@shop.test",
    "notification@shop.test",
  ])("%s is bulk", (from) => {
    expect(parseMessage(raw({ text: "x", headers: { From: from } })).bulk).toBe(true);
  });

  it("an ordinary person's address is not bulk", () => {
    expect(parseMessage(raw({ text: "x", headers: { From: "noreen@example.test" } })).bulk).toBe(false);
  });

  it("reads Reply-To", () => {
    expect(parseMessage(raw({ text: "x", headers: { "Reply-To": "Kim <Kim@Lead.test>" } })).replyTo).toBe("kim@lead.test");
    expect(parseMessage(raw({ text: "x" })).replyTo).toBeNull();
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
