import { describe, it, expect } from "vitest";
import { readCappedText, readJsonCapped, DEFAULT_MAX_BODY_BYTES } from "../body";

// Audit 2026-12-02: public routes buffered whole bodies with request.json()/
// text() before any size check; a Content-Length check alone misses chunked bodies.

function chunked(chunks: Uint8Array[]): Request {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
  return new Request("http://localhost/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
}

const bytes = (n: number) => new Uint8Array(n).fill(0x61); // "a"

describe("readCappedText", () => {
  it("returns the body under the cap", async () => {
    const r = await readCappedText(new Request("http://localhost/x", { method: "POST", body: "hello" }), 10);
    expect(r).toEqual({ ok: true, text: "hello" });
  });

  it("accepts a body exactly at the cap", async () => {
    const r = await readCappedText(chunked([bytes(10)]), 10);
    expect(r.ok).toBe(true);
  });

  it("rejects an honest Content-Length over the cap without reading", async () => {
    const req = new Request("http://localhost/x", { method: "POST", body: "a".repeat(11), headers: { "content-length": "11" } });
    expect(await readCappedText(req, 10)).toEqual({ ok: false, status: 413 });
  });

  it("rejects a chunked body with no Content-Length once it passes the cap", async () => {
    expect(await readCappedText(chunked([bytes(6), bytes(6)]), 10)).toEqual({ ok: false, status: 413 });
  });

  it("returns empty text for a request with no body", async () => {
    expect(await readCappedText(new Request("http://localhost/x", { method: "POST" }), 10)).toEqual({ ok: true, text: "" });
  });

  it("returns 400 when the stream errors (client abort)", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes(3));
        controller.error(new Error("aborted"));
      },
    });
    const req = new Request("http://localhost/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(await readCappedText(req, 10)).toEqual({ ok: false, status: 400 });
  });

  it("decodes UTF-8 split across chunks", async () => {
    const euro = new TextEncoder().encode("€");
    const r = await readCappedText(chunked([euro.slice(0, 1), euro.slice(1)]), 10);
    expect(r).toEqual({ ok: true, text: "€" });
  });

  it("defaults to 64 KB", () => {
    expect(DEFAULT_MAX_BODY_BYTES).toBe(64 * 1024);
  });
});

describe("readJsonCapped", () => {
  it("parses JSON", async () => {
    const r = await readJsonCapped(new Request("http://localhost/x", { method: "POST", body: '{"a":1}' }));
    expect(r).toEqual({ ok: true, value: { a: 1 } });
  });

  it("returns 400 for invalid or empty JSON", async () => {
    expect(await readJsonCapped(new Request("http://localhost/x", { method: "POST", body: "{nope" }))).toEqual({ ok: false, status: 400 });
    expect(await readJsonCapped(new Request("http://localhost/x", { method: "POST" }))).toEqual({ ok: false, status: 400 });
  });

  it("returns 413 past the cap", async () => {
    expect(await readJsonCapped(chunked([bytes(DEFAULT_MAX_BODY_BYTES + 1)]))).toEqual({ ok: false, status: 413 });
  });
});
