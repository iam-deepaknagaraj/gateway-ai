/**
 * `gateway-ai keys list` and `gateway-ai keys add <provider>`. They talk to the running server, never to its database.
 * A provider key is typed at a hidden prompt (or read from GATEWAY_PROVIDER_KEY), so it stays out of the shell history.
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

/** Questions on one input. Hidden answers are not echoed; piped input is read line by line. */
function prompter(input, output) {
  let muted = false;
  const screen = new Writable({ write: (chunk, _enc, done) => (muted || output.write(chunk), done()) });
  const rl = createInterface({ input, output: screen, terminal: Boolean(input.isTTY) });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async ask(question, { hidden = false } = {}) {
      output.write(question);
      muted = hidden;
      const { value, done } = await lines.next();
      muted = false;
      if (hidden) output.write("\n");
      return done ? "" : value.trim();
    },
    close: () => rl.close(),
  };
}

export async function runKeys({ action, preset, origin, label, params = [], env = process.env, input = process.stdin, output = process.stdout }) {
  if (!["list", "add"].includes(action)) throw new Error("Use:  gateway-ai keys list   or   gateway-ai keys add <provider>");
  if (action === "add" && !preset) throw new Error("Name the provider, for example:  gateway-ai keys add groq");
  const ui = prompter(input, output);
  let token = "";
  let signedIn = false;
  const call = async (path, body, method = body ? "POST" : "GET") => {
    const res = await fetch(`${origin}/api${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) }).catch(() => {
      throw new Error(`Gateway is not answering at ${origin}. Start it first (gateway-ai), or give its address with --url.`);
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const e = data?.error;
      throw Object.assign(new Error(typeof e === "string" ? e : (e?.message ?? `Gateway answered ${res.status}`)), { type: e?.type });
    }
    return data;
  };
  try {
    const status = await call("/auth/status");
    if (status.setupRequired) throw new Error(`No admin account yet. Open ${origin} and create one first.`);
    if (!status.authDisabled) {
      if (env.ADMIN_TOKEN) token = env.ADMIN_TOKEN;
      else {
        const username = await ui.ask("Gateway username: ");
        const password = await ui.ask("Gateway password: ", { hidden: true });
        const login = (code) => call("/auth/login", { username, password, ...(code ? { code } : {}) });
        const session = await login().catch(async (e) => {
          if (e.type !== "totp_required") throw e;
          return login(await ui.ask("6-digit code: "));
        });
        token = session.token;
        signedIn = true;
      }
    }

    if (action === "list") {
      const accounts = await call("/accounts");
      if (!accounts.length) return void output.write("No provider keys yet. Add one with:  gateway-ai keys add <provider>\n");
      for (const a of accounts) output.write(`  ${String(a.id).padEnd(4)} ${a.providerName.padEnd(24)} ${a.label.padEnd(20)} ${(a.keyHint || "no key").padEnd(12)} ${a.enabled ? "on" : "off"}\n`);
      return;
    }

    const presets = await call("/provider-presets");
    const wanted = preset.toLowerCase();
    const p = presets.find((x) => x.id === wanted || x.name.toLowerCase() === wanted);
    const providers = await call("/providers");
    let provider = providers.find((x) => x.name.toLowerCase() === wanted || (p && (x.baseUrl === p.baseUrl || x.name === p.name)));
    if (!provider && !p) throw new Error(`Unknown provider "${preset}". Some ids: ${presets.slice(0, 12).map((x) => x.id).join(", ")}, ...`);

    // ask for the key before creating anything, so giving up leaves no empty provider behind
    const keyless = (provider?.auth ?? p?.auth ?? []).every((o) => o.method === "none");
    const apiKey = env.GATEWAY_PROVIDER_KEY ?? (keyless ? "" : await ui.ask("Provider key (hidden, Enter for none): ", { hidden: true }));

    if (!provider) provider = await call("/providers", { preset: p.id, params: Object.fromEntries(params.map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)])) });
    const account = await call("/accounts", { providerId: provider.id, label: label || "cli", apiKey });
    output.write(`Added ${provider.name} (${label || "cli"}). Testing it...\n`);
    const test = await call(`/accounts/${account.id}/test`, undefined, "POST");
    output.write(test.ok ? `It works: ${test.models} models.\n` : `The key was saved, but the test failed: ${test.message}\n`);
  } finally {
    if (signedIn) await call("/auth/logout", undefined, "POST").catch(() => {});
    ui.close();
  }
}
