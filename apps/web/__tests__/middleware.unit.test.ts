import { describe, it, expect } from "vitest";
import { middleware } from "../middleware";
import { NextRequest } from "next/server";

function makeRequest(path = "/app/jobs"): NextRequest {
  return new NextRequest(`http://localhost${path}`);
}

describe("security headers middleware", () => {
  it("sets X-Frame-Options: DENY", async () => {
    const res = middleware(makeRequest());
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("sets X-Content-Type-Options: nosniff", async () => {
    const res = middleware(makeRequest());
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("sets Referrer-Policy", async () => {
    const res = middleware(makeRequest());
    expect(res.headers.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin"
    );
  });

  it("sets Permissions-Policy disabling unused APIs", async () => {
    const res = middleware(makeRequest());
    const policy = res.headers.get("Permissions-Policy") ?? "";
    expect(policy).toContain("camera=()");
    expect(policy).toContain("microphone=()");
    expect(policy).toContain("geolocation=()");
  });

  it("allows microphone on /app/capture only", async () => {
    const capture = middleware(makeRequest("/app/capture"));
    expect(capture.headers.get("Permissions-Policy") ?? "").toContain("microphone=(self)");
    const elsewhere = middleware(makeRequest("/app"));
    expect(elsewhere.headers.get("Permissions-Policy") ?? "").toContain("microphone=()");
    expect(elsewhere.headers.get("Permissions-Policy") ?? "").not.toContain("microphone=(self)");
  });

  it("sets Content-Security-Policy with frame-ancestors none", async () => {
    const res = middleware(makeRequest());
    const csp = res.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("default-src 'self'");
  });

  it("sets Strict-Transport-Security", async () => {
    const res = middleware(makeRequest());
    const hsts = res.headers.get("Strict-Transport-Security") ?? "";
    expect(hsts).toContain("max-age=31536000");
    expect(hsts).toContain("includeSubDomains");
  });

  it("applies headers to API routes", async () => {
    const res = middleware(makeRequest("/api/v1/jobs"));
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("applies headers to auth routes", async () => {
    const res = middleware(makeRequest("/api/v1/auth/login"));
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  // MCP and OAuth endpoints authenticate in their own handlers (TASK-261);
  // the middleware must pass them through, never redirect to /login.
  it.each(["/api/mcp", "/.well-known/oauth-protected-resource", "/api/oauth/token"])(
    "passes %s through without a login redirect",
    (path) => {
      const res = middleware(makeRequest(path));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("x-middleware-next")).toBe("1");
    },
  );

  // The consent page sets its own CSP: form-action must name the app's
  // redirect origin, which the global `form-action 'self'` would block.
  it("leaves CSP and Referrer-Policy on /api/oauth/authorize to the route", () => {
    const res = middleware(makeRequest("/api/oauth/authorize"));
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
    expect(res.headers.get("Referrer-Policy")).toBeNull();
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(middleware(makeRequest("/api/oauth/token")).headers.get("Content-Security-Policy")).toContain(
      "form-action 'self'",
    );
  });
});
