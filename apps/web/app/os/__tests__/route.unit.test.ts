import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ session: null as null | { role: string }, base: undefined as string | undefined }));
vi.mock("@/lib/auth/session", () => ({ getSession: async () => state.session }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ DOVETAILS_OS_PUBLIC_URL: state.base }) }));

import { GET } from "../route";

const id = "6f1c1d3e-7a4b-4c2d-9e8f-0a1b2c3d4e5f";
const get = (q: string) => GET(new Request(`http://fsm.test/os${q}`));

describe("GET /os", () => {
  beforeEach(() => {
    state.session = { role: "owner" };
    state.base = "https://os.example.com";
  });

  it("redirects an owner with a valid uuid to DovetailsOS, passing only the id", async () => {
    const r = await get(`?m=${id}&evil=1`);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`https://os.example.com/?m=${id}`);
  });

  it("rejects a bad uuid", async () => {
    expect((await get("?m=nope")).status).toBe(400);
    expect((await get("")).status).toBe(400);
  });

  it("answers 503 when DOVETAILS_OS_PUBLIC_URL is unset", async () => {
    state.base = undefined;
    expect((await get(`?m=${id}`)).status).toBe(503);
  });

  it("refuses a non-owner with 403", async () => {
    state.session = { role: "admin" };
    expect((await get(`?m=${id}`)).status).toBe(403);
    state.session = { role: "tech" };
    expect((await get(`?m=${id}`)).status).toBe(403);
  });

  it("sends a signed-out visitor to login, then back to /os", async () => {
    state.session = null;
    const r = await get(`?m=${id}`);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`/login?next=${encodeURIComponent(`/os?m=${id}`)}`);
  });
});
