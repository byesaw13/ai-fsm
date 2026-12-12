import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { maybeRunPlaceSync, _resetPlaceSyncThrottle } from "./place-sync.js";

describe("maybeRunPlaceSync", () => {
  beforeEach(() => {
    _resetPlaceSyncThrottle();
    process.env.LOCATION_INTERNAL_KEY = "k";
    process.env.WEB_INTERNAL_URL = "http://web.test";
  });

  it("POSTs to the web tier with the internal key", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    await maybeRunPlaceSync(1_000_000, f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://web.test/api/internal/place-sync");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("k");
  });

  it("runs at most once per minute", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    await maybeRunPlaceSync(1_000_000, f as unknown as typeof fetch);
    await maybeRunPlaceSync(1_030_000, f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(1);
    await maybeRunPlaceSync(1_060_000, f as unknown as typeof fetch);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("does not throw when the call fails or returns an error", async () => {
    const boom = vi.fn(async () => {
      throw new Error("down");
    });
    await expect(maybeRunPlaceSync(1, boom as unknown as typeof fetch)).resolves.toBeUndefined();
    _resetPlaceSyncThrottle();
    const bad = vi.fn(async () => new Response("no", { status: 500 }));
    await expect(maybeRunPlaceSync(1, bad as unknown as typeof fetch)).resolves.toBeUndefined();
  });

  it("skips silently without the internal key", async () => {
    delete process.env.LOCATION_INTERNAL_KEY;
    const f = vi.fn();
    await maybeRunPlaceSync(1, f as unknown as typeof fetch);
    expect(f).not.toHaveBeenCalled();
  });
});
