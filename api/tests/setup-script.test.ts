import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const script = resolve("scripts/setup.mjs");
let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "setup-"));
});

/** Runs the script with a throwaway home folder, so no real settings are touched. */
const run = (...args: string[]) => execFileSync(process.execPath, [script, ...args, "--skip-check"], { env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData") }, encoding: "utf8", stdio: "pipe" });
const file = (...parts: string[]) => join(home, ...parts);
const read = (...parts: string[]) => readFileSync(file(...parts), "utf8");
const put = (parts: string[], text: string) => {
  mkdirSync(file(...parts.slice(0, -1)), { recursive: true });
  writeFileSync(file(...parts), text);
};

describe("one-command editor setup", () => {
  it("adds to a Continue config without losing what is there", () => {
    put([".continue", "config.yaml"], "name: mine\n# keep me\nmodels:\n  - name: local\n    provider: ollama\n    model: qwen\n  - name: auto\n    provider: openai\n    model: auto\n    apiBase: http://localhost:3000/v1\n    apiKey: ar-old\nrules:\n  - be brief\n");
    run("continue", "--key", "ar-new", "--model", "auto,coding");
    const text = read(".continue", "config.yaml");
    const config = parse(text);
    expect(config.name).toBe("mine");
    expect(config.rules).toEqual(["be brief"]);
    expect(text).toContain("# keep me");
    expect(config.models.map((m: { name: string }) => m.name)).toEqual(["local", "ai-routes auto", "ai-routes coding", "ai-routes autocomplete"]);
    expect(text).not.toContain("ar-old");
    expect(readdirSync(file(".continue")).some((f) => f.endsWith(".bak"))).toBe(true);
    run("continue", "--key", "ar-new", "--model", "auto,coding"); // running it again adds nothing twice
    expect(parse(read(".continue", "config.yaml")).models).toHaveLength(4);
  });

  it("merges into Claude Code settings", () => {
    put([".claude", "settings.json"], '{"theme":"dark","env":{"FOO":"1"}}');
    run("claude-code", "--key", "ar-k", "--url", "http://localhost:3000/v1", "--model", "coding fast");
    const s = JSON.parse(read(".claude", "settings.json"));
    expect(s.theme).toBe("dark");
    expect(s.env).toMatchObject({ FOO: "1", ANTHROPIC_BASE_URL: "http://localhost:3000", ANTHROPIC_AUTH_TOKEN: "ar-k", ANTHROPIC_MODEL: "coding", ANTHROPIC_DEFAULT_HAIKU_MODEL: "fast" });
  });

  it("replaces only the gateway's part of a Codex config", () => {
    put([".codex", "config.toml"], 'model = "gpt"\napproval_policy = "never"\n\n[model_providers.ai-routes]\nbase_url = "old"\n\n[profiles.x]\nmodel = "keep"\n');
    run("codex", "--key", "ar-k");
    const text = read(".codex", "config.toml");
    expect(text.startsWith('model = "auto"\nmodel_provider = "ai-routes"')).toBe(true);
    expect(text).toContain('approval_policy = "never"');
    expect(text).toContain('[profiles.x]\nmodel = "keep"');
    expect(text).not.toContain('"old"');
    expect(text.match(/\[model_providers\.ai-routes\]/g)).toHaveLength(1);
  });

  it("creates Aider and OpenCode settings from nothing", () => {
    run("aider", "--key", "ar-k");
    run("opencode", "--key", "ar-k");
    expect(parse(read(".aider.conf.yml"))).toEqual({ "openai-api-base": "http://localhost:3000/v1", "openai-api-key": "ar-k", model: "openai/auto" });
    expect(JSON.parse(read(".config", "opencode", "opencode.json")).provider["ai-routes"].options.apiKey).toBe("ar-k");
  });

  it("sets up Copilot Chat, Zed and Goose, keeping their other settings", () => {
    const desktop = process.platform === "win32" ? ["AppData"] : process.platform === "darwin" ? ["Library", "Application Support"] : [".config"];
    const zed = process.platform === "win32" ? ["AppData", "Zed"] : [".config", "zed"];
    const goose = process.platform === "win32" ? ["AppData", "Block", "goose", "config"] : [".config", "goose"];
    put([...desktop, "Code", "User", "chatLanguageModels.json"], '[{"name":"other","vendor":"x"},{"name":"ai-routes","vendor":"customendpoint","apiKey":"${input:secret}","models":[]}]');
    put([...zed, "settings.json"], '{\n  // my theme\n  "theme": "One",\n}\n');
    for (const tool of ["copilot", "zed", "goose"]) run(tool, "--key", "ar-k", "--model", "coding");
    const copilot = JSON.parse(read(...desktop, "Code", "User", "chatLanguageModels.json"));
    expect(copilot.map((p: { name: string }) => p.name)).toEqual(["other", "ai-routes"]);
    expect(copilot[1].apiKey).toBe("${input:secret}");
    expect(copilot[1].models[0]).toMatchObject({ id: "coding", url: "http://localhost:3000/v1/chat/completions" });
    const settings = read(...zed, "settings.json");
    expect(settings).toContain("// my theme");
    expect(settings).toContain('"api_url": "http://localhost:3000/v1"');
    expect(parse(read(...goose, "config.yaml"))).toMatchObject({ GOOSE_PROVIDER: "openai", OPENAI_HOST: "http://localhost:3000", GOOSE_MODEL: "coding" });
  });

  it("leaves a file it cannot read, and writes nothing for a dry run or a missing key", () => {
    put([".claude", "settings.json"], "{ // comment\n}");
    expect(() => run("claude-code", "--key", "ar-k")).toThrow(/left alone/);
    expect(read(".claude", "settings.json")).toBe("{ // comment\n}");
    expect(run("aider", "--key", "ar-secret", "--dry-run")).not.toContain("ar-secret");
    expect(() => run("aider")).toThrow(/gateway key/);
    expect(existsSync(file(".aider.conf.yml"))).toBe(false);
  });
});
