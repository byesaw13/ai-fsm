import { afterEach, describe, expect, it, vi } from "vitest";
import { callInternalApi, internalApiBase } from "../../internal-api";
import { ToolUserError } from "../types";

const TOKEN = "unit-service-token-0123456789-abcdef";

function respond(status: number, json: unknown) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(json, { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("callInternalApi", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("defaults to loopback on PORT and honours INTERNAL_API_BASE", () => {
    vi.stubEnv("INTERNAL_API_BASE", "");
    vi.stubEnv("PORT", "");
    expect(internalApiBase()).toBe("http://127.0.0.1:3000");
    vi.stubEnv("PORT", "4100");
    expect(internalApiBase()).toBe("http://127.0.0.1:4100");
    vi.stubEnv("INTERNAL_API_BASE", "http://web:3000/");
    expect(internalApiBase()).toBe("http://web:3000");
  });

  it("sends the service token, the caller's client name and the trace id", async () => {
    vi.stubEnv("DOVETAILS_OS_SERVICE_TOKEN", TOKEN);
    vi.stubEnv("INTERNAL_API_BASE", "");
    vi.stubEnv("PORT", "");
    const fetchMock = respond(201, { id: "e1" });
    const out = await callInternalApi("claude", "POST", "/api/v1/estimates", { a: 1 }, { traceId: "t-1" });
    expect(out).toEqual({ status: 201, json: { id: "e1" } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:3000/api/v1/estimates");
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${TOKEN}`, "x-mcp-client": "claude", "x-trace-id": "t-1" });
    expect(init?.body).toBe(JSON.stringify({ a: 1 }));
  });

  it("turns a 4xx into a ToolUserError with the route's message and field issues", async () => {
    vi.stubEnv("DOVETAILS_OS_SERVICE_TOKEN", TOKEN);
    respond(400, { error: { message: "Invalid request body", details: { issues: [{ path: ["client_id"], message: "Invalid uuid" }] } } });
    const err = await callInternalApi("c", "POST", "/api/v1/estimates", {}).catch((e) => e);
    expect(err).toBeInstanceOf(ToolUserError);
    expect(err.message).toBe("Invalid request body: client_id Invalid uuid");

    respond(422, { error: { message: "Invalid pricing settings", details: { card_fee_pct: ["Too big"] } } });
    const flat = await callInternalApi("c", "PATCH", "/api/v1/pricing/settings", {}).catch((e) => e);
    expect(flat.message).toBe("Invalid pricing settings: card_fee_pct Too big");
  });

  it("hides a 5xx behind a plain Error", async () => {
    vi.stubEnv("DOVETAILS_OS_SERVICE_TOKEN", TOKEN);
    respond(500, { error: { message: "Failed to create estimate" } });
    const err = await callInternalApi("c", "POST", "/api/v1/estimates", {}).catch((e) => e);
    expect(err).not.toBeInstanceOf(ToolUserError);
    expect(err).toBeInstanceOf(Error);
  });

  it("refuses send/portal paths and paths outside /api/v1 before any request", async () => {
    vi.stubEnv("DOVETAILS_OS_SERVICE_TOKEN", TOKEN);
    const fetchMock = respond(200, {});
    for (const path of ["/api/v1/estimates/x/send", "/api/v1/portal/x", "/api/v1/../mcp", "/api/oauth/token"]) {
      await expect(callInternalApi("c", "POST", path, {})).rejects.toThrow(/not allowed/);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is disabled without the service token", async () => {
    vi.stubEnv("DOVETAILS_OS_SERVICE_TOKEN", "");
    await expect(callInternalApi("c", "POST", "/api/v1/estimates", {})).rejects.toThrow(/DOVETAILS_OS_SERVICE_TOKEN/);
  });
});
