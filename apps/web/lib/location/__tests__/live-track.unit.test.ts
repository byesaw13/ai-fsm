import { describe, expect, it } from "vitest";
import { liveTrackPointsSql } from "../live-track";

describe("liveTrackPointsSql", () => {
  it("keeps shadow phone points out of the live track", () => {
    const drive = liveTrackPointsSql("latitude, longitude");
    const map = liveTrackPointsSql("occurred_at::text, latitude, longitude");

    for (const sql of [drive, map]) {
      expect(sql).toContain("COALESCE(external_id, '') NOT LIKE 'shadow:%'");
      expect(sql).toContain("latitude IS NOT NULL");
      expect(sql).toContain("longitude IS NOT NULL");
      expect(sql).toContain("occurred_at >= $2::timestamptz");
      expect(sql).toContain("occurred_at <= $3::timestamptz");
    }

    expect(drive).toContain("SELECT latitude, longitude");
    expect(map).toContain("SELECT occurred_at::text, latitude, longitude");
  });
});
