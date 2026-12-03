import { describe, it, expect } from "vitest";
import { readForm } from "../oauth/http";

// Audit fix T2: readForm used to check Content-Length and then buffer the whole body.
function chunkedForm(bytes: number): Request {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("a=" + "b".repeat(bytes - 2)));
      controller.close();
    },
  });
  return new Request("http://localhost/token", {
    method: "POST",
    body: stream,
    duplex: "half",
    headers: { "content-type": "application/x-www-form-urlencoded" },
  } as RequestInit);
}

describe("readForm", () => {
  it("parses a form under 16 KB", async () => {
    expect((await readForm(chunkedForm(100)))?.get("a")).toHaveLength(98);
  });

  it("returns null for a chunked form past 16 KB with no Content-Length", async () => {
    expect(await readForm(chunkedForm(16 * 1024 + 1))).toBeNull();
  });
});
