import { describe, expect, it } from "vitest";
import { isApiPath } from "../src/dev-ui.js";

describe("one port in development", () => {
  it("sends API paths to the API and pages to the interface", () => {
    for (const url of ["/api/stats", "/v1/models?x=1", "/v1beta/models", "/ollama/api/tags", "/mcp", "/health"]) expect(isApiPath(url), url).toBe(true);
    for (const url of ["/", "/providers", "/models", "/src/main.tsx", "/apis", "/v1-notes", "/@vite/client"]) expect(isApiPath(url), url).toBe(false);
  });
});
