import { describe, expect, it } from "vitest";
import { adminTokenProblem, MIN_ADMIN_TOKEN } from "../src/lib/admin-auth.js";

describe("ADMIN_TOKEN strength", () => {
  const long = "x".repeat(MIN_ADMIN_TOKEN);

  it("refuses a short token on a network address", () => {
    expect(adminTokenProblem({ ADMIN_TOKEN: "123" }, "0.0.0.0")).toMatch(/too short/);
    expect(adminTokenProblem({ ADMIN_TOKEN: "x".repeat(MIN_ADMIN_TOKEN - 1) }, "0.0.0.0")).toMatch(/too short/);
  });

  it("accepts a token of the minimum length or more", () => {
    expect(adminTokenProblem({ ADMIN_TOKEN: long }, "0.0.0.0")).toBeNull();
    expect(adminTokenProblem({ ADMIN_TOKEN: "1234" }, "0.0.0.0")).toBeNull();
    expect(adminTokenProblem({ ADMIN_TOKEN: long + "more" }, "192.168.1.5")).toBeNull();
  });

  it("does not mind on this computer only", () => {
    for (const host of ["127.0.0.1", "localhost", "::1"]) expect(adminTokenProblem({ ADMIN_TOKEN: "1" }, host)).toBeNull();
  });

  it("can be switched off for a trusted network", () => {
    expect(adminTokenProblem({ ADMIN_TOKEN: "1", ALLOW_INSECURE_ADMIN: "1" }, "0.0.0.0")).toBeNull();
  });

  it("leaves a missing token to the existing check", () => {
    expect(adminTokenProblem({}, "0.0.0.0")).toBeNull();
  });

  it("tells the user how to make a good one", () => {
    expect(adminTokenProblem({ ADMIN_TOKEN: "123" }, "0.0.0.0")).toMatch(/randomBytes/);
  });
});
