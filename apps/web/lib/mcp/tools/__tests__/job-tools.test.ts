import { beforeEach, describe, expect, it, vi } from "vitest";

const { callRoute, readRows } = vi.hoisted(() => ({ callRoute: vi.fn(), readRows: vi.fn() }));
vi.mock("../write/call-route", () => ({ callRoute }));
vi.mock("../../read-session", () => ({
  withReadOnlySession: (_ctx: unknown, fn: (exec: unknown) => unknown) =>
    fn({ query: async (text: string, params: unknown[]) => ({ rows: readRows(text, params) }) }),
}));

import listJobs from "../list-jobs";
import updateJob from "../write/update-job";
import changeJobStatus from "../write/change-job-status";
import mergeJobs, { summarize as mergeSummary } from "../write/merge-jobs";
import archiveJob from "../write/archive-job";
import managePropertyContact from "../write/manage-property-contact";
import updateProperty from "../write/update-property";

const ctx = { userId: "u", accountId: "a", role: "owner", traceId: "t", client: "claude" } as const;
const J1 = "11111111-1111-4111-8111-111111111111";
const J2 = "22222222-2222-4222-8222-222222222222";
const J3 = "33333333-3333-4333-8333-333333333333";
const P1 = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  callRoute.mockReset();
  readRows.mockReset();
});

describe("list_jobs", () => {
  it("leaves archived jobs out unless asked", async () => {
    const exec = { query: vi.fn(async () => ({ rows: [] })) };
    await listJobs.run(exec as any, ctx as any, { client_id: J1 });
    expect((exec.query.mock.calls[0] as any)[1][3]).not.toContain("cancelled");
    await listJobs.run(exec as any, ctx as any, { client_id: J1, include_archived: true });
    expect((exec.query.mock.calls[1] as any)[1][3]).toBeNull();
    await listJobs.run(exec as any, ctx as any, { status: ["cancelled"] });
    expect((exec.query.mock.calls[2] as any)[1][3]).toEqual(["cancelled"]);
  });
});

describe("update_job", () => {
  it("sends only changed fields and reports from/to", async () => {
    readRows.mockReturnValue([{ title: "SMS Inquiry", description: null, property_id: null, client_id: "c", property_client_id: "c", property_found: P1 }]);
    callRoute.mockResolvedValue({ json: { data: { title: "Insulate pipes", property_id: P1 } } });
    const out = (await updateJob.run(ctx as any, { job_id: J1, title: "Insulate pipes", property_id: P1 })) as any;
    expect(callRoute.mock.calls[0].slice(1)).toEqual(["PATCH", `/api/v1/jobs/${J1}`, { title: "Insulate pipes", property_id: P1 }]);
    expect(out.changed).toEqual([
      { field: "title", from: "SMS Inquiry", to: "Insulate pipes" },
      { field: "property_id", from: null, to: P1 },
    ]);
    expect(out.note).toBeUndefined();
  });

  it("warns when the property is filed under another customer, refuses an unknown one", async () => {
    readRows.mockReturnValue([{ title: "X", property_id: null, client_id: "c", property_client_id: "other", property_found: P1 }]);
    callRoute.mockResolvedValue({ json: { data: { property_id: P1 } } });
    expect(((await updateJob.run(ctx as any, { job_id: J1, property_id: P1 })) as any).note).toMatch(/different customer/);
    readRows.mockReturnValue([{ title: "X", property_id: null, client_id: "c", property_found: null }]);
    await expect(updateJob.run(ctx as any, { job_id: J1, property_id: P1 })).rejects.toThrow("Property not found");
  });
});

describe("change_job_status", () => {
  it("does not offer cancelled (that is archive_job)", async () => {
    await expect(changeJobStatus.run(ctx as any, { job_id: J1, status: "cancelled" })).rejects.toThrow();
    expect(callRoute).not.toHaveBeenCalled();
  });
});

describe("merge_jobs", () => {
  const jobs = [
    { id: J1, title: "Insulate exposed pipes", status: "quoted", client_id: "karen", client_name: "Karen Cronin" },
    { id: J2, title: "Insulate exposed pipes", status: "draft", client_id: "karen", client_name: "Karen Cronin" },
    { id: J3, title: "SMS Inquiry", status: "draft", client_id: "karen", client_name: "Karen Cronin" },
  ];

  it("summarizes who, what moves, and that duplicates are archived", async () => {
    readRows.mockImplementation((text: string) =>
      text.includes("FROM jobs j") ? jobs : text.includes("invoice_number") ? [] : [{ visits: 0, texts: 3, invoices: 0, expenses: 1, estimates: 0 }],
    );
    const s = await mergeSummary(ctx as any, { keep_job_id: J1, duplicate_job_ids: [J2, J3] });
    expect(s.title).toBe("Merge 2 jobs into Insulate exposed pipes");
    expect(s.body).toBe("Karen Cronin: Insulate exposed pipes, SMS Inquiry → moves 3 texts, 1 expense; duplicates archived");
    expect(s.entity_id).toBe(J1);
  });

  it("refuses self-merge, another customer's job, and finished jobs before filing", async () => {
    await expect(mergeSummary(ctx as any, { keep_job_id: J1, duplicate_job_ids: [J1] })).rejects.toThrow(/itself/);
    readRows.mockImplementation((text: string) =>
      text.includes("FROM jobs j") ? [jobs[0], { ...jobs[1], client_id: "bob" }] : text.includes("invoice_number") ? [] : [{ visits: 0, texts: 0, invoices: 0, expenses: 0, estimates: 0 }],
    );
    await expect(mergeSummary(ctx as any, { keep_job_id: J1, duplicate_job_ids: [J2] })).rejects.toThrow(/different customer/);
    readRows.mockImplementation((text: string) =>
      text.includes("FROM jobs j") ? [jobs[0], { ...jobs[1], status: "invoiced" }] : text.includes("invoice_number") ? [] : [{ visits: 0, texts: 0, invoices: 0, expenses: 0, estimates: 0 }],
    );
    await expect(mergeSummary(ctx as any, { keep_job_id: J1, duplicate_job_ids: [J2] })).rejects.toThrow(/finished/);
  });

  it("is a delete-risk tool hidden from DovetailsOS, passing the approved revision", async () => {
    expect(mergeJobs.risk).toBe("delete");
    expect(archiveJob.risk).toBe("delete");
    expect(mergeJobs.hiddenFrom).toEqual(["dovetails-os"]);
    callRoute.mockResolvedValue({ json: { data: { job_id: J1 } } });
    await mergeJobs.run({ ...ctx, approvedRevision: "rev" } as any, { keep_job_id: J1, duplicate_job_ids: [J2] });
    expect(callRoute.mock.calls[0][4]).toEqual({ expectedRevision: "rev" });
  });
});

describe("manage_property_contact", () => {
  it("adds a seller not on file as owner", async () => {
    callRoute.mockResolvedValue({ json: { data: { id: "pc1", role: "owner" } } });
    await managePropertyContact.run(ctx as any, { property_id: P1, action: "add", role: "owner", external_name: "Sam Seller" });
    expect(callRoute.mock.calls[0].slice(1)).toEqual([
      "POST",
      `/api/v1/properties/${P1}/contacts`,
      { role: "owner", client_id: null, external_name: "Sam Seller", external_phone: null, external_email: null, notes: null },
    ]);
  });

  it("finds the one contact with a role to remove, and lists contacts when unsure", async () => {
    readRows.mockReturnValue([{ id: "pc9", role: "realtor", name: "Karen Cronin" }]);
    callRoute.mockResolvedValue({ json: {} });
    await managePropertyContact.run(ctx as any, { property_id: P1, action: "remove", role: "realtor" });
    expect(callRoute.mock.calls[0].slice(1, 3)).toEqual(["DELETE", `/api/v1/properties/${P1}/contacts/pc9`]);
    readRows.mockReturnValue([
      { id: "pc1", role: "owner", name: "A" },
      { id: "pc2", role: "owner", name: "B" },
    ]);
    await expect(managePropertyContact.run(ctx as any, { property_id: P1, action: "remove", role: "owner" })).rejects.toThrow(
      /A \(owner, pc1\); B \(owner, pc2\)/,
    );
  });

  it("needs exactly one of client_id or external_name", async () => {
    await expect(managePropertyContact.run(ctx as any, { property_id: P1, action: "add", role: "owner" })).rejects.toThrow(/either/);
  });
});

describe("update_property", () => {
  it("fills a missing town only", async () => {
    readRows.mockReturnValue([{ name: null, address: "30 Kendall Pond Rd #52", city: null, state: null, zip: null }]);
    callRoute.mockResolvedValue({ json: { data: { city: "Derry" } } });
    const out = (await updateProperty.run(ctx as any, { property_id: P1, city: "Derry", address: "30 Kendall Pond Rd #52" })) as any;
    expect(callRoute.mock.calls[0][3]).toEqual({ city: "Derry" });
    expect(out.changed).toEqual([{ field: "city", from: null, to: "Derry" }]);
  });
});
