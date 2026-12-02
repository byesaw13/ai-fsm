import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.fn();
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: (...a: unknown[]) => sendMail(...a) }) },
}));

import { sendEmail } from "../mailer";

describe("sendEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SMTP_HOST", "smtp.test");
    vi.stubEnv("SMTP_USER", "u");
    vi.stubEnv("SMTP_PASS", "p");
    sendMail.mockResolvedValue({});
  });

  it("marks every send as automated so the Gmail sync can skip it", async () => {
    const r = await sendEmail({ to: "a@b.test", subject: "Hi", html: "<p>x</p>" });
    expect(r.ok).toBe(true);
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ headers: { "X-Dovetails-Automated": "1" } }),
    );
  });
});
