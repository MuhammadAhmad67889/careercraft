import { afterEach, describe, expect, it, vi } from "vitest";
import { sendMail } from "./mail";

const SMTP_KEYS = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"] as const;
const savedEnv = new Map<string, string | undefined>();

afterEach(() => {
  for (const key of SMTP_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  vi.restoreAllMocks();
});

describe("sendMail without SMTP configured", () => {
  it("does not log the message body, which can carry a reset link", async () => {
    for (const key of SMTP_KEYS) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await sendMail({
      subject: "Reset your CareerCraft password",
      text: "Use this link: http://localhost:3000/reset-password?token=secret-token",
      to: "person@example.com",
    });
    expect(result.delivered).toBe(false);
    const logged = log.mock.calls.flat().join("\n");
    expect(logged).not.toContain("secret-token");
    expect(logged).not.toContain("reset-password");
    expect(logged).not.toContain("person@example.com");
  });
});
