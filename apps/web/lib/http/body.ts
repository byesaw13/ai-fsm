/**
 * Size-capped request body readers for routes reachable without a session.
 *
 * request.json()/text() buffer the whole body before any check, and a
 * Content-Length check alone misses chunked bodies. These read the stream and
 * stop as soon as the cap is passed. They never throw: callers return the
 * status themselves, so an existing catch can't turn a 413 into a 400 or 500.
 */

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

export type BodyError = { ok: false; status: 400 | 413 };
export type CappedText = { ok: true; text: string } | BodyError;
export type CappedJson = { ok: true; value: unknown } | BodyError;

/** The raw body as UTF-8 text, or 413 past `maxBytes`, or 400 if the stream fails. */
export async function readCappedText(req: Request, maxBytes = DEFAULT_MAX_BODY_BYTES): Promise<CappedText> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, status: 413 };
  if (!req.body) return { ok: true, text: "" };

  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 413 };
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return { ok: false, status: 400 };
  }
  return { ok: true, text: text + decoder.decode() };
}

/** The body parsed as JSON, or 413 past `maxBytes`, or 400 for a bad stream or invalid/empty JSON. */
export async function readJsonCapped(req: Request, maxBytes = DEFAULT_MAX_BODY_BYTES): Promise<CappedJson> {
  const body = await readCappedText(req, maxBytes);
  if (!body.ok) return body;
  try {
    return { ok: true, value: JSON.parse(body.text) };
  } catch {
    return { ok: false, status: 400 };
  }
}
