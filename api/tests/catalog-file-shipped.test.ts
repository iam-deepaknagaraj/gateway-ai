import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILT_IN_CATALOG_KEY, catalogFileSchema, verifyCatalogSignature } from "../src/providers/catalog-file.js";

// the file in the repository is the one Gateway downloads: it must parse, carry a source for every limit, and match its signature
const file = join(process.cwd(), "..", "catalog", "catalog.json");
describe("the shipped catalog", () => {
  it("parses and every limit has a source and a day", () => {
    const parsed = catalogFileSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    for (const m of parsed.models) if (m.limits) expect(m.source && m.checked).toBeTruthy();
  });
  it("is signed with the key built into the app", () => {
    const sig = readFileSync(`${file}.sig`, "utf8").trim();
    expect(BUILT_IN_CATALOG_KEY).not.toBe("");
    expect(verifyCatalogSignature(readFileSync(file), sig, BUILT_IN_CATALOG_KEY)).toBe(true);
  });
});
