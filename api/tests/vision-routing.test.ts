import { beforeAll, describe, expect, it } from "vitest";

process.env.PGLITE_DIR = "memory://";
process.env.MASTER_KEY = "66".repeat(32);

beforeAll(async () => {
  await (await import("../src/db/migrate.js")).migrateDb();
  const { db } = await import("../src/db/client.js");
  const s = await import("../src/db/schema.js");
  const { encrypt } = await import("../src/lib/crypto.js");
  const add = async (name: string, models: string[]) => {
    const [p] = await db.insert(s.providers).values({ name, type: "openai-compat", baseUrl: "http://127.0.0.1:9" }).returning();
    const [a] = await db.insert(s.accounts).values({ providerId: p.id, label: name, encryptedCredential: encrypt("k") }).returning();
    await db.insert(s.accountModels).values(models.map((model) => ({ accountId: a.id, model, testStatus: "ok" })));
    return p.id;
  };
  const textOnly = await add("Texty", ["plain-70b"]);
  await add("Seer", ["pixtral-12b", "deepseek-ocr"]);
  await add("AI Horde", ["koboldcpp/gemma-4-12B-it"]);
  const [r] = await db.insert(s.routes).values({ alias: "textroute", strategy: "priority" }).returning();
  await db.insert(s.routeTargets).values({ routeId: r.id, providerId: textOnly, upstreamModel: "plain-70b", position: 0 });
});

describe("images", () => {
  it("borrows a model that can see when the route has none, and leaves text requests alone", async () => {
    const { resolve } = await import("../src/gateway/router.js");
    const models = async (vision: boolean) => {
      const r = await resolve("textroute", { vision });
      return r.ok ? r.candidates.map((c) => c.upstreamModel) : r.message;
    };
    expect(await models(false)).toEqual(["plain-70b"]);
    expect(await models(true)).toEqual(["pixtral-12b"]);
  });

  it("keeps a screenshot that a tool returned", async () => {
    const { anthropicToOpenAI } = await import("../src/gateway/compat.js");
    const out = anthropicToOpenAI({ model: "m", messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }] }] }] }) as { messages: any[] };
    expect(out.messages[0]).toMatchObject({ role: "tool", tool_call_id: "t1" });
    expect(out.messages[1].role).toBe("user");
    expect(out.messages[1].content[1].image_url.url).toBe("data:image/png;base64,AAA");
  });
});
