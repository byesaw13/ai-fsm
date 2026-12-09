import { describe, expect, it } from "vitest";
import { parsePhoneEventId, phoneEventTime } from "../event-key";

const A = "phone-sms-in:ace7e45e-75ad-4e49-b2cb-2f95036f3960:sms:6230:1796163918454";
const B = "phone-sms-in:af6d18b7-5255-4adb-999a-8a5a41296466:sms:6230:1796163918454";

describe("parsePhoneEventId", () => {
  it("gives the same key for the same text on two installs", () => {
    expect(parsePhoneEventId(A)).toEqual({ prefix: "phone-sms-in", kind: "sms", timeMs: 1796163918454 });
    expect(parsePhoneEventId(B)).toEqual(parsePhoneEventId(A));
  });
  it("reads outbound texts and calls", () => {
    expect(parsePhoneEventId("phone-sms-out:dev1:sms:9:1796163918454")?.prefix).toBe("phone-sms-out");
    expect(parsePhoneEventId("phone-call:dev1:call:12:1796163918454")).toEqual({
      prefix: "phone-call",
      kind: "call",
      timeMs: 1796163918454,
    });
  });
  it("ignores ids from other senders", () => {
    expect(parsePhoneEventId("ext-1")).toBeNull();
    expect(parsePhoneEventId("phone-sms-out:dev1:sms:9")).toBeNull();
    expect(parsePhoneEventId(null)).toBeNull();
    expect(parsePhoneEventId("gmail:abc:def:1:1796163918454")).toBeNull();
  });
});

describe("phoneEventTime", () => {
  const now = 1796163918454 + 60_000;
  it("returns the message time", () => {
    expect(phoneEventTime(A, now)?.getTime()).toBe(1796163918454);
  });
  it("rejects future and implausibly old times", () => {
    expect(phoneEventTime(A, 1796163918454 - 10 * 60_000)).toBeNull();
    expect(phoneEventTime("phone-sms-in:d:sms:1:1000000000000", now)).toBeNull();
  });
});
