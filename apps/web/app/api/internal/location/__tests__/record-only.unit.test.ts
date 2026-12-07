import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.LOCATION_PERSON_MAP = JSON.stringify({ nick: "user-nick" });
});

const mockApplyCompanyDayOnConnect = vi.fn();
vi.mock("@/lib/my-day/van-start-day", async () => {
  const actual = await vi.importActual<typeof import("@/lib/my-day/van-start-day")>(
    "@/lib/my-day/van-start-day",
  );
  return {
    ...actual,
    applyCompanyDayOnConnect: (...args: unknown[]) => mockApplyCompanyDayOnConnect(...args),
  };
});

const mockReduceLocationEvent = vi.fn();
vi.mock("@/lib/location/segments", async () => {
  const actual = await vi.importActual<typeof import("@/lib/location/segments")>(
    "@/lib/location/segments",
  );
  return {
    ...actual,
    reduceLocationEvent: (...args: unknown[]) => mockReduceLocationEvent(...args),
  };
});

const mockQueryOne = vi.fn();
const mockClientQuery = vi.fn();
const mockClientRelease = vi.fn();
const mockPool = { connect: vi.fn() };

vi.mock("@/lib/db", () => ({
  getPool: () => mockPool,
  queryOne: (...a: unknown[]) => mockQueryOne(...a),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/push/send", () => ({
  sendPushToUser: vi.fn(),
  sendPushToOwners: vi.fn(),
}));

vi.mock("@/lib/field/confirm-visit", () => ({
  applyGpsPresenceToVisit: vi.fn(),
  autoRecordScheduledVisitPresence: vi.fn(),
  shouldCompleteVisitFromPresence: vi.fn(),
}));

vi.mock("@/lib/field/open-work-orders", () => ({
  listOpenWorkOrdersAtProperty: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/field/stamp-live-prompted", () => ({
  stampLivePromptedAt: vi.fn(),
}));

import { ingestLocationEvent } from "@/lib/location/ingest-event";

const ACCOUNT = "aaaaaaaa-0000-0000-0000-000000000001";

function queries(): string[] {
  return mockClientQuery.mock.calls.map((call) => String(call[0]));
}

function insertRaw(): unknown {
  const insert = mockClientQuery.mock.calls.find((call) =>
    String(call[0]).includes("INSERT INTO location_events"),
  );
  const params = insert?.[1] as unknown[] | undefined;
  return JSON.parse(String(params?.at(-1)));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockReduceLocationEvent.mockReturnValue({});
  mockPool.connect.mockResolvedValue({ query: mockClientQuery, release: mockClientRelease });
  mockClientQuery.mockImplementation(() => Promise.resolve({ rows: [] }));
  mockApplyCompanyDayOnConnect.mockResolvedValue({
    clockIn: true,
    startSession: true,
    startOdometer: 48210,
  });
  mockQueryOne.mockImplementation((sql: string) => {
    if (sql.includes("FROM accounts a JOIN users u")) {
      return Promise.resolve({ account_id: ACCOUNT });
    }
    if (sql.includes("location_tracking_enabled")) {
      return Promise.resolve({ enabled: true, paused: false, active_session: false });
    }
    return Promise.resolve(null);
  });
});

describe("ingestLocationEvent recordOnly", () => {
  it("stores the event and does not open a segment or call the reducer", async () => {
    const body = {
      kind: "vehicle_connect",
      vehicle_bluetooth: "AA:BB:CC:DD:EE:FF",
      person: "Nick",
      external_id: "shadow:evt-1",
      occurred_at: "2026-09-21T12:00:00.000Z",
    };
    const res = await ingestLocationEvent(body, {
      recordOnly: true,
      source: "phone",
      mode: "shadow",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recorded: "shadow" });
    expect(mockReduceLocationEvent).not.toHaveBeenCalled();
    expect(mockApplyCompanyDayOnConnect).not.toHaveBeenCalled();
    expect(mockClientRelease).toHaveBeenCalledOnce();

    const sqls = queries();
    expect(sqls.some((sql) => sql.includes("INSERT INTO location_events"))).toBe(true);
    expect(sqls.some((sql) => sql.includes("COMMIT"))).toBe(true);
    expect(sqls.some((sql) => sql.includes("location_segments"))).toBe(false);
    expect(sqls.some((sql) => sql.includes("FROM vehicles"))).toBe(false);
    expect(insertRaw()).toEqual({ ...body, source: "phone", mode: "shadow" });
  });

  it("returns duplicate before insert when the external id was already stored", async () => {
    mockQueryOne.mockImplementation((sql: string) => {
      if (sql.includes("FROM accounts a JOIN users u")) {
        return Promise.resolve({ account_id: ACCOUNT });
      }
      if (sql.includes("location_tracking_enabled")) {
        return Promise.resolve({ enabled: true, paused: false, active_session: false });
      }
      if (sql.includes("FROM location_events")) {
        return Promise.resolve({ id: "already" });
      }
      return Promise.resolve(null);
    });

    const res = await ingestLocationEvent(
      {
        kind: "vehicle_connect",
        vehicle_bluetooth: "AA:BB:CC:DD:EE:FF",
        external_id: "shadow:dup",
      },
      { recordOnly: true, source: "phone", mode: "shadow" },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ duplicate: true });
    expect(mockPool.connect).not.toHaveBeenCalled();
    expect(mockReduceLocationEvent).not.toHaveBeenCalled();
  });

  it("keeps the request body as raw and still reduces when opts are omitted", async () => {
    const body = {
      kind: "vehicle_connect",
      vehicle_bluetooth: "AA:BB:CC:DD:EE:FF",
      person: "Nick",
      occurred_at: "2026-09-21T12:00:00.000Z",
    };
    const res = await ingestLocationEvent(body);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.recorded).toBeUndefined();
    expect(json).toEqual({
      ok: true,
      current_segment_id: null,
      opened: null,
      closed: false,
    });
    expect(mockReduceLocationEvent).toHaveBeenCalledOnce();
    expect(insertRaw()).toEqual(body);
  });
});
