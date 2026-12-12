import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create };
  },
}));

import { classifySms } from "../classify";

const ctx = { openEstimates: [], recentJobs: [], recentMessages: [] };
const answer = (input: Record<string, unknown>) =>
  create.mockResolvedValue({ content: [{ type: "tool_use", name: "classify_sms", input }] });

const FULL = {
  is_business: true,
  message_type: "new_inquiry",
  confidence: "high",
  customer_name: null,
  job_title: "Fix gate",
  job_type: "repair",
  description: "Gate sags",
  urgency: "flexible",
  reply: "Thanks — Nick @ Dovetails",
  target_estimate_id: null,
  fit: "accept",
  fit_reason: "General repair",
};

describe("classifySms (TASK-275)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ANTHROPIC_API_KEY = "test";
  });

  it("passes the fit through", async () => {
    answer(FULL);
    const r = await classifySms({ message: "My gate sags", phone: "+16035551234", context: ctx });
    expect(r).toMatchObject({ confidence: "high", fit: "accept", fit_reason: "General repair" });
  });

  it("treats a missing business answer as a guess (low confidence)", async () => {
    const { is_business: _drop, ...rest } = FULL;
    answer(rest);
    const r = await classifySms({ message: "hi", phone: "+16035551234", context: ctx });
    expect(r.is_business).toBe(true);
    expect(r.confidence).toBe("low");
  });

  it("falls back to unsure for an unknown fit", async () => {
    answer({ ...FULL, fit: "maybe" });
    const r = await classifySms({ message: "My gate sags", phone: "+16035551234", context: ctx });
    expect(r.fit).toBe("unsure");
  });

  it("asks the model to be strict about new inquiries", async () => {
    answer(FULL);
    await classifySms({ message: "is this Nick?", phone: "+16035551234", context: ctx });
    const req = create.mock.calls[0][0];
    expect(req.system).toContain("must name specific work");
    expect(req.tools[0].input_schema.required).toEqual(expect.arrayContaining(["fit", "fit_reason"]));
  });
});
