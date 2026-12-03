import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  checkRateLimit,
  getClientIp,
  clientKey,
  peekRateLimit,
  LOGIN_RATE_LIMIT,
  SENSITIVE_RATE_LIMIT,
  GENERAL_RATE_LIMIT,
  _resetStore,
  type RateLimitConfig,
} from "../rate-limit";

beforeEach(() => {
  _resetStore();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// checkRateLimit — basic allow / deny
// ---------------------------------------------------------------------------

describe("checkRateLimit", () => {
  const config: RateLimitConfig = { limit: 3, windowSeconds: 60 };

  it("allows requests within limit", () => {
    const r1 = checkRateLimit("test:ip", config);
    const r2 = checkRateLimit("test:ip", config);
    const r3 = checkRateLimit("test:ip", config);

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(true);
    expect(r3.remaining).toBe(0);
  });

  it("denies requests exceeding limit", () => {
    checkRateLimit("test:ip", config);
    checkRateLimit("test:ip", config);
    checkRateLimit("test:ip", config);

    const r4 = checkRateLimit("test:ip", config);
    expect(r4.allowed).toBe(false);
    expect(r4.remaining).toBe(0);
  });

  it("isolates different keys", () => {
    checkRateLimit("key:a", config);
    checkRateLimit("key:a", config);
    checkRateLimit("key:a", config);
    // key:a is at limit — key:b should still be allowed
    const result = checkRateLimit("key:b", config);
    expect(result.allowed).toBe(true);
  });

  it("returns resetAt in the future", () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const result = checkRateLimit("test:reset", config);
    expect(result.resetAt).toBeGreaterThan(nowSeconds);
  });

  it("slides the window — old entries expire and allow new requests", () => {
    const shortConfig: RateLimitConfig = { limit: 2, windowSeconds: 10 };
    checkRateLimit("slide:ip", shortConfig);
    checkRateLimit("slide:ip", shortConfig);
    // At limit now

    expect(checkRateLimit("slide:ip", shortConfig).allowed).toBe(false);

    // Advance time past the window
    vi.advanceTimersByTime(11_000);

    const after = checkRateLimit("slide:ip", shortConfig);
    expect(after.allowed).toBe(true);
  });

  it("remaining counts down correctly", () => {
    const r1 = checkRateLimit("count:ip", config);
    expect(r1.remaining).toBe(2);

    const r2 = checkRateLimit("count:ip", config);
    expect(r2.remaining).toBe(1);

    const r3 = checkRateLimit("count:ip", config);
    expect(r3.remaining).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// clientKey / getClientIp — trusted-peer rule (audit 2026-12-02, H: XFF bypass)
// ---------------------------------------------------------------------------

const CLOUDFLARED = "172.30.10.2";

function req(headers: Record<string, string>): Request {
  return new Request("http://localhost/", { headers });
}

describe("clientKey", () => {
  it("uses CF-Connecting-IP when the peer (X-Real-IP) is cloudflared", () => {
    expect(clientKey(req({ "x-real-ip": CLOUDFLARED, "cf-connecting-ip": "203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("gives two tunnel visitors separate keys", () => {
    const a = clientKey(req({ "x-real-ip": CLOUDFLARED, "cf-connecting-ip": "203.0.113.7" }));
    const b = clientKey(req({ "x-real-ip": CLOUDFLARED, "cf-connecting-ip": "198.51.100.9" }));
    expect(a).not.toBe(b);
  });

  it("falls back to the peer when cloudflared sends an invalid CF-Connecting-IP", () => {
    expect(clientKey(req({ "x-real-ip": CLOUDFLARED, "cf-connecting-ip": "not-an-ip" }))).toBe(CLOUDFLARED);
  });

  it("falls back to the peer when cloudflared sends no CF-Connecting-IP", () => {
    expect(clientKey(req({ "x-real-ip": CLOUDFLARED }))).toBe(CLOUDFLARED);
  });

  it("ignores a forged CF-Connecting-IP from an untrusted peer", () => {
    expect(clientKey(req({ "x-real-ip": "192.168.40.50", "cf-connecting-ip": "203.0.113.7" }))).toBe("192.168.40.50");
  });

  it("never reads X-Forwarded-For", () => {
    expect(clientKey(req({ "x-real-ip": "192.168.40.50", "x-forwarded-for": "1.2.3.4, 5.6.7.8" }))).toBe("192.168.40.50");
    expect(clientKey(req({ "x-forwarded-for": "1.2.3.4" }))).toBe("unknown");
  });

  it('returns "unknown" when there is no X-Real-IP', () => {
    expect(clientKey(req({}))).toBe("unknown");
  });

  it("honours TRUSTED_PROXY_CIDRS", () => {
    vi.stubEnv("TRUSTED_PROXY_CIDRS", "10.9.0.0/30");
    try {
      expect(clientKey(req({ "x-real-ip": "10.9.0.2", "cf-connecting-ip": "203.0.113.7" }))).toBe("203.0.113.7");
      expect(clientKey(req({ "x-real-ip": CLOUDFLARED, "cf-connecting-ip": "203.0.113.7" }))).toBe(CLOUDFLARED);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("getClientIp follows the same rule", () => {
    expect(getClientIp(req({ "x-real-ip": "192.168.40.50", "x-forwarded-for": "1.2.3.4", "cf-connecting-ip": "5.6.7.8" }))).toBe("192.168.40.50");
  });

  it("rotating forged headers from one peer is blocked after the limit", () => {
    let last = true;
    for (let i = 0; i < LOGIN_RATE_LIMIT.limit + 1; i++) {
      const key = clientKey(req({ "x-real-ip": "192.168.40.50", "x-forwarded-for": `1.2.3.${i}`, "cf-connecting-ip": `5.6.7.${i}` }));
      last = checkRateLimit(`login:${key}`, LOGIN_RATE_LIMIT).allowed;
    }
    expect(last).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// peekRateLimit — failures-only accounting
// ---------------------------------------------------------------------------

describe("peekRateLimit", () => {
  const config: RateLimitConfig = { limit: 2, windowSeconds: 60 };

  it("reports without counting", () => {
    for (let i = 0; i < 10; i++) expect(peekRateLimit("p:ip", config).allowed).toBe(true);
  });

  it("denies once the recorded hits reach the limit", () => {
    checkRateLimit("p:ip", config);
    expect(peekRateLimit("p:ip", config).allowed).toBe(true);
    checkRateLimit("p:ip", config);
    expect(peekRateLimit("p:ip", config).allowed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Windows longer than 15 minutes survive the background prune
// ---------------------------------------------------------------------------

describe("long windows", () => {
  it("an hour-long limit still counts hits after the 10-minute prune runs", () => {
    const hourly: RateLimitConfig = { limit: 2, windowSeconds: 3600 };
    checkRateLimit("h:ip", hourly);
    checkRateLimit("h:ip", hourly);
    vi.advanceTimersByTime(30 * 60 * 1000); // two prune sweeps, 30 minutes later
    expect(checkRateLimit("h:ip", hourly).allowed).toBe(false);
  });

  it("an hour-long limit resets after the hour", () => {
    const hourly: RateLimitConfig = { limit: 1, windowSeconds: 3600 };
    checkRateLimit("h2:ip", hourly);
    vi.advanceTimersByTime(3601 * 1000);
    expect(checkRateLimit("h2:ip", hourly).allowed).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Preset configs — sanity checks
// ---------------------------------------------------------------------------

describe("preset configs", () => {
  it("LOGIN_RATE_LIMIT allows 5 requests then denies", () => {
    _resetStore();
    for (let i = 0; i < LOGIN_RATE_LIMIT.limit; i++) {
      expect(checkRateLimit("login:x", LOGIN_RATE_LIMIT).allowed).toBe(true);
    }
    expect(checkRateLimit("login:x", LOGIN_RATE_LIMIT).allowed).toBe(false);
  });

  it("SENSITIVE_RATE_LIMIT has higher limit than LOGIN", () => {
    expect(SENSITIVE_RATE_LIMIT.limit).toBeGreaterThan(LOGIN_RATE_LIMIT.limit);
  });

  it("GENERAL_RATE_LIMIT has higher limit than SENSITIVE", () => {
    expect(GENERAL_RATE_LIMIT.limit).toBeGreaterThan(
      SENSITIVE_RATE_LIMIT.limit
    );
  });
});
