import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analysisLimitMessage,
  coverLetterLimitMessage,
  interviewLimitMessage,
  linkedinLimitMessage,
  resumeLimitMessage,
  roadmapLimitMessage,
} from "./plans";

/**
 * Paid plans are planned pricing only: there is no checkout, so no
 * surface may imply a visitor can buy or upgrade today. These tests
 * pin the plain wording on the landing page, in the limit messages a
 * user actually hits, and in the README, so the three cannot drift
 * apart again.
 */

const root = join(__dirname, "..", "..");
const landing = readFileSync(join(root, "src/app/page.tsx"), "utf8");
const readme = readFileSync(join(root, "README.md"), "utf8");

describe("planned pricing honesty", () => {
  it("landing page says paid plans are not available to buy yet", () => {
    expect(landing).toContain(
      "Planned pricing — Pro and Premium are not available to buy yet.",
    );
    // Both paid cards carry the note next to their price.
    expect(
      landing.split("Planned pricing — not available to buy yet.").length - 1,
    ).toBe(2);
    expect(landing).toContain("There is no checkout");
  });

  it("landing page has no buy, checkout, or upgrade control", () => {
    expect(landing).not.toMatch(/checkout is in demo mode/i);
    expect(landing).not.toMatch(/>\s*(buy|upgrade|subscribe|checkout)/i);
    expect(landing).not.toMatch(/href="[^"]*(checkout|billing|upgrade)/i);
  });

  it("limit messages never tell the user to upgrade", () => {
    const messages = [
      resumeLimitMessage("free"),
      analysisLimitMessage("free"),
      coverLetterLimitMessage("free"),
      interviewLimitMessage("free"),
      roadmapLimitMessage("free"),
      linkedinLimitMessage("free"),
    ];
    for (const message of messages) {
      expect(message).not.toMatch(/upgrade/i);
      expect(message).toContain("not available to buy yet");
    }
  });

  it("README agrees with the landing page", () => {
    expect(readme).toContain("Pro at $9.99/month");
    expect(readme).toContain("Premium at $19.99/month");
    expect(readme).toContain("not available to buy yet");
    expect(readme).toContain("There is no checkout");
    expect(landing).toContain("$9.99 / month");
    expect(landing).toContain("$19.99 / month");
  });
});
