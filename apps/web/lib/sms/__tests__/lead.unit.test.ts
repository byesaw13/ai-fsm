import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
  createIntakeRecords: vi.fn(),
  findClientByContact: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ getPool: () => ({ connect: async () => ({ query: m.query, release: m.release }) }) }));
vi.mock("@/lib/intake/records", () => ({ createIntakeRecords: m.createIntakeRecords }));
vi.mock("@/lib/clients/match", () => ({
  findClientByContact: m.findClientByContact,
  phoneDigits: (p: string) => p.replace(/\D/g, "").slice(-10),
}));

import { fileSms, leadDescription } from "../lead";
import type { SmsClassification } from "../classify";

const AI: SmsClassification = {
  is_business: true,
  message_type: "new_inquiry",
  confidence: "high",
  customer_name: "Karen Cronin",
  job_title: "Insulate exposed pipes",
  job_type: "plumbing",
  description: "Pipes under the sink need insulating",
  urgency: "this_week",
  reply: "Thanks! Nick @ Dovetails",
  target_estimate_id: null,
  fit: "accept",
  fit_reason: "Basic plumbing, no licensed trade needed",
};

/** Answer the filing queries by what they select. */
function db(opts: { job?: { id: string; title: string } | null; request?: string | null } = {}) {
  m.query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM jobs")) return { rows: opts.job ? [opts.job] : [] };
    if (sql.includes("FROM booking_requests")) return { rows: opts.request ? [{ id: opts.request }] : [] };
    if (sql.includes("INSERT INTO clients")) return { rows: [{ id: "new-client" }] };
    if (sql.includes("SELECT name FROM clients")) return { rows: [{ name: "Karen" }] };
    return { rows: [] };
  });
}

const base = {
  accountId: "acct",
  phone: "+16035551234",
  message: "Can you insulate the pipes under my sink?",
  ai: AI,
  existingClient: { id: "client-1", name: "Karen" },
  makeLead: true,
};

const sqls = () => m.query.mock.calls.map((c) => String(c[0]));

describe("fileSms", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.createIntakeRecords.mockResolvedValue({ bookingId: "req-1", jobId: null });
    m.findClientByContact.mockResolvedValue(null);
  });

  it("locks on the number before reading anything", async () => {
    db();
    await fileSms(base);
    const lock = m.query.mock.calls.find((c) => String(c[0]).includes("pg_advisory_xact_lock"));
    expect(lock?.[1]).toEqual(["sms-intake:acct:6035551234"]);
    expect(sqls().findIndex((s) => s.includes("pg_advisory_xact_lock"))).toBeLessThan(
      sqls().findIndex((s) => s.includes("FROM jobs")),
    );
    expect(sqls().at(-1)).toBe("COMMIT");
    expect(m.release).toHaveBeenCalled();
  });

  it("makes a lead, never a job, when nothing is open", async () => {
    db();
    const r = await fileSms(base);
    expect(r).toMatchObject({ requestId: "req-1", requestCreated: true, job: null });
    expect(m.createIntakeRecords).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        existingClientId: "client-1",
        serviceCategory: "plumbing",
        preferredContact: "sms",
        intakeMetadata: expect.objectContaining({ source: "sms", job_title: "Insulate exposed pipes" }),
      }),
    );
    expect(sqls().some((s) => s.includes("INSERT INTO jobs"))).toBe(false);
  });

  it("files on the open job and makes no lead", async () => {
    db({ job: { id: "job-1", title: "Pipe insulation" } });
    const r = await fileSms(base);
    expect(r.job).toEqual({ id: "job-1", title: "Pipe insulation" });
    expect(m.createIntakeRecords).not.toHaveBeenCalled();
  });

  it("files on the open request and makes no second lead", async () => {
    db({ request: "req-open" });
    const r = await fileSms(base);
    expect(r).toMatchObject({ requestId: "req-open", requestCreated: false });
    expect(m.createIntakeRecords).not.toHaveBeenCalled();
  });

  it("makes no lead when not asked to", async () => {
    db();
    const r = await fileSms({ ...base, makeLead: false });
    expect(r.requestId).toBeNull();
    expect(m.createIntakeRecords).not.toHaveBeenCalled();
  });

  it("finds a client another text just made, under the lock", async () => {
    db();
    m.findClientByContact.mockResolvedValue("client-raced");
    const r = await fileSms({ ...base, existingClient: null });
    expect(r).toMatchObject({ clientId: "client-raced", isNewClient: false });
    expect(sqls().some((s) => s.includes("INSERT INTO clients"))).toBe(false);
  });

  it("makes a client for a confident text from a new number", async () => {
    db();
    const r = await fileSms({ ...base, existingClient: null });
    expect(r).toMatchObject({ clientId: "new-client", clientName: "Karen Cronin", isNewClient: true });
  });

  it("rolls back and releases when something fails", async () => {
    db();
    m.createIntakeRecords.mockRejectedValue(new Error("boom"));
    await expect(fileSms(base)).rejects.toThrow("boom");
    expect(sqls()).toContain("ROLLBACK");
    expect(m.release).toHaveBeenCalled();
  });
});

describe("leadDescription", () => {
  it("keeps the text and the fit for the owner", () => {
    const d = leadDescription("Can you fix my panel?", { ...AI, fit: "decline", fit_reason: "Panel work needs an electrician", urgency: "asap" });
    expect(d).toContain('Text: "Can you fix my panel?"');
    expect(d).toContain("Fit: likely refer out — Panel work needs an electrician");
    expect(d).toContain("Urgent");
  });
});
