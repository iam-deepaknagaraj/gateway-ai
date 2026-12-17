import { describe, expect, it } from "vitest";
import { isNewer, updateCommands } from "../src/lib/update-check.js";

describe("update check", () => {
  it("compares versions by number, not by text", () => {
    expect(isNewer("1.0.9", "1.0.8")).toBe(true);
    expect(isNewer("1.0.10", "1.0.9")).toBe(true);
    expect(isNewer("1.1.0", "1.0.99")).toBe(true);
    expect(isNewer("2.0.0", "1.9.9")).toBe(true);
    expect(isNewer("1.0.8", "1.0.8")).toBe(false);
    expect(isNewer("1.0.7", "1.0.8")).toBe(false);
  });

  it("gives the right commands for npm and Docker", () => {
    expect(updateCommands("npm", "1.2.3")).toContain("npm install -g gateway-ai@1.2.3");
    expect(updateCommands("docker", "1.2.3")[0]).toContain("docker pull thedeepaknagaraj/gateway-ai");
  });
});
