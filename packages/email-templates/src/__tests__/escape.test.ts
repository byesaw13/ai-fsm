import { describe, it, expect } from "vitest";
import {
  escapeHtml,
  bookingConfirmedEmailHtml,
  invoiceEmailHtml,
  invoiceEmailText,
  reviewRequestEmailHtml,
} from "../index.js";

// Audit fix T3: customer-supplied text must never become markup in an email.
const EVIL = `<a href="https://evil.example">Click</a>`;

describe("escapeHtml", () => {
  it("escapes markup and quotes", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });

  it("treats null and undefined as empty", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
  });
});

describe("HTML templates escape customer text", () => {
  it("booking confirmation: a link in the name arrives as plain text", () => {
    const html = bookingConfirmedEmailHtml({
      clientName: EVIL,
      serviceDescription: EVIL,
    } as unknown as Parameters<typeof bookingConfirmedEmailHtml>[0]);
    expect(html).not.toContain(`<a href="https://evil.example">`);
    expect(html).toContain("&lt;a href=&quot;https://evil.example&quot;&gt;Click&lt;/a&gt;");
  });

  it("review request escapes name, job title and tech name", () => {
    const html = reviewRequestEmailHtml({ clientName: EVIL, jobTitle: EVIL, techName: EVIL } as unknown as Parameters<typeof reviewRequestEmailHtml>[0]);
    expect(html).not.toContain("<a href=\"https://evil.example\">");
  });

  it("plain-text templates keep the raw text", () => {
    const text = invoiceEmailText({ clientName: "Pat & Sam", invoiceNumber: "INV-1" } as unknown as Parameters<typeof invoiceEmailText>[0]);
    expect(text).toContain("Hi Pat & Sam,");
    const html = invoiceEmailHtml({ clientName: "Pat & Sam", invoiceNumber: "INV-1" } as unknown as Parameters<typeof invoiceEmailHtml>[0]);
    expect(html).toContain("Hi Pat &amp; Sam,");
  });
});
