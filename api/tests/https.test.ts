import { describe, expect, it } from "vitest";
import { httpsSettings } from "../src/lib/https.js";

describe("HTTPS for other devices", () => {
  it("is off unless a certificate and key are given", () => {
    expect(httpsSettings({})).toBeNull();
    expect(httpsSettings({ TLS_CERT: "c.pem" })).toHaveProperty("error");
  });

  it("is not opened to the network without an admin token", () => {
    expect(httpsSettings({ TLS_CERT: "c", TLS_KEY: "k" })).toHaveProperty("error");
    expect(httpsSettings({ TLS_CERT: "c", TLS_KEY: "k", ADMIN_TOKEN: "t" })).toEqual({ cert: "c", key: "k", host: "0.0.0.0", port: 3443 });
  });
});
