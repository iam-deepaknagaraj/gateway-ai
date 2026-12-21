import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pathToFileURL } from "node:url";
const setup: any = await import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), "..", "bin", "setup.mjs")).href);
const origin = "http://localhost:3000";
const key = "ar-abcdefghijklmnop";
let home = "";
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), "gw-setup-"))));
afterEach(() => rmSync(home, { recursive: true, force: true }));
const go = (id: string, extra: object = {}, opts: object = {}) => {
  const p = setup.plan(id, { home, origin, key, ...extra });
  return { p, done: setup.apply(p, opts) };
};

describe("the list of agents", () => {
  it("has the agents the plan names, each with a way to set it up", () => {
    const ids = setup.tools().map((t: any) => t.id);
    for (const id of ["claude-code", "codex", "gemini-cli", "cursor", "cline", "roo", "opencode", "aider", "continue", "zed"]) expect(ids).toContain(id);
    expect(setup.tools().every((t: any) => ["json", "toml", "yaml", "rc", "manual"].includes(t.how))).toBe(true);
  });
  it("an unknown agent is a clear error", () => {
    expect(() => setup.plan("emacs", { home, origin, key })).toThrow(/Unknown agent/);
  });
});

describe("JSON agents", () => {
  it("Claude Code: adds env to a new file", () => {
    go("claude-code", { model: "auto" });
    const j = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
    expect(j.env).toEqual({ ANTHROPIC_BASE_URL: origin, ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_MODEL: "auto" });
  });
  it("keeps what was already there and backs the old file up", () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ theme: "dark", env: { KEEP: "1" } }));
    const { done } = go("claude-code");
    const j = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8"));
    expect(j.theme).toBe("dark");
    expect(j.env.KEEP).toBe("1");
    expect(done[0].backup).toBeTruthy();
    expect(JSON.parse(readFileSync(done[0].backup, "utf8"))).toEqual({ theme: "dark", env: { KEEP: "1" } });
  });
  it("a file with comments is left exactly as it was", () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    const f = join(home, ".claude", "settings.json");
    writeFileSync(f, '{ // mine\n "a": 1 }');
    expect(() => go("claude-code")).toThrow(/left alone/);
    expect(readFileSync(f, "utf8")).toBe('{ // mine\n "a": 1 }');
    expect(readdirSync(join(home, ".claude"))).toEqual(["settings.json"]);
  });
  it("OpenCode: adds a provider and makes it the default", () => {
    go("opencode", { model: "smart" });
    const j = JSON.parse(readFileSync(join(home, ".config", "opencode", "opencode.json"), "utf8"));
    expect(j.provider.gateway.options).toEqual({ baseURL: `${origin}/v1`, apiKey: key });
    expect(j.model).toBe("gateway/smart");
  });
});

describe("TOML and YAML agents", () => {
  it("Codex: the key is never written; running twice changes nothing more", () => {
    const f = join(home, ".codex", "config.toml");
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(f, '[profiles.x]\nname = "x"\n');
    go("codex");
    const once = readFileSync(f, "utf8");
    expect(once).not.toContain(key);
    expect(once.indexOf('model_provider = "gateway"')).toBeLessThan(once.indexOf("[profiles.x]"));
    expect(once).toContain("[model_providers.gateway]");
    go("codex");
    expect(readFileSync(f, "utf8")).toBe(once);
  });
  it("Codex: an existing model_provider is not overridden", () => {
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".codex", "config.toml"), 'model_provider = "other"\n');
    expect(() => go("codex")).toThrow(/already sets model_provider/);
  });
  it("Aider: a marked block that is replaced, not duplicated", () => {
    const f = join(home, ".aider.conf.yml");
    writeFileSync(f, "dark-mode: true\n");
    go("aider", { model: "auto" });
    go("aider", { model: "smart" });
    const t = readFileSync(f, "utf8");
    expect(t).toContain("dark-mode: true");
    expect(t.match(/openai-api-base/g)).toHaveLength(1);
    expect(t).toContain("model: openai/smart");
    expect(t).not.toContain("openai/auto");
  });
  it("Aider: its own setting of the same name stops it", () => {
    writeFileSync(join(home, ".aider.conf.yml"), "model: gpt-4o\n");
    expect(() => go("aider")).toThrow(/already sets "model"/);
  });
});

describe("dry run and manual agents", () => {
  it("a dry run writes nothing", () => {
    const { done } = go("claude-code", {}, { dryRun: true });
    expect(done[0].written).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  });
  it("agents with no safe file to edit only show the values, with the key left out", () => {
    const p = setup.plan("cursor", { home, origin, key });
    expect(p.files).toEqual([]);
    expect(p.values.join("\n")).toContain("/v1");
    expect(p.values.join("\n")).not.toContain(key);
  });
});

describe("Qwen Code and Crush", () => {
  it("writes their files and keeps what was there", () => {
    const home = mkdtempSync(join(tmpdir(), "setup-"));
    mkdirSync(join(home, ".qwen"), { recursive: true });
    writeFileSync(join(home, ".qwen", "settings.json"), '{"theme":"dark"}');
    const qwen = setup.plan("qwen-code", { home, origin: "http://localhost:3000", key: "ar-k" });
    expect(JSON.parse(qwen.files[0].text)).toMatchObject({ theme: "dark", model: { name: "auto" }, env: { GATEWAY_API_KEY: "ar-k" } });
    const crush = setup.plan("crush", { home, origin: "http://localhost:3000", key: "ar-k" });
    expect(crush.files[0].text).toContain('provider add gateway --type completions --base-url "http://localhost:3000/v1"');
  });
});
