import { describe, expect, it } from "vitest";
import { codeMatches, newApprovalCode } from "../codes";

describe("approval codes", () => {
  it("is six digits with a sha256 hex hash", () => {
    const { code, hash } = newApprovalCode();
    expect(code).toMatch(/^\d{6}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("matches its own hash and no other six digits", () => {
    const { code, hash } = newApprovalCode();
    expect(codeMatches(code, hash)).toBe(true);
    const other = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    expect(codeMatches(other, hash)).toBe(false);
    expect(codeMatches("", hash)).toBe(false);
    expect(codeMatches(code, "not-a-hash")).toBe(false);
  });

  it("1000 codes yield more than 990 distinct values", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) seen.add(newApprovalCode().code);
    expect(seen.size).toBeGreaterThan(990);
  });
});
