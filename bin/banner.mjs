/** What the `gateway-ai` command prints while it starts. Colour is left out for pipes and with NO_COLOR. */
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const dim = paint("90");
const bold = paint("1");
const green = paint("32");
const yellow = paint("33");

// "~" stands for a backtick, which this kind of string cannot hold
const NAME = String.raw`
   _____       _
  / ____|     | |
 | |  __  __ _| |_ _____      ____ _ _   _
 | | |_ |/ _~ | __/ _ \ \ /\ / / _~ | | | |
 | |__| | (_| | ||  __/\ V  V / (_| | |_| |
  \_____|\__,_|\__\___| \_/\_/ \__,_|\__, |
                                      __/ |
                                     |___/`
  .slice(1)
  .replaceAll("~", "`")
  .split("\n");

/** Each row in the brand colours, violet at the left to pink at the right. */
function gradient(line) {
  if (!color) return line;
  const from = [130, 80, 251];
  const to = [249, 75, 168];
  const width = Math.max(...NAME.map((l) => l.length));
  return [...line].map((ch, i) => `\x1b[38;2;${from.map((a, k) => Math.round(a + ((to[k] - a) * i) / width)).join(";")}m${ch}`).join("") + "\x1b[0m";
}

export function printBanner({ version, envFile, home, host }) {
  if (envFile) console.log(dim(`  📄 Loaded settings from ${envFile}`));
  console.log(`\n${NAME.map(gradient).join("\n")}\n`);
  console.log(dim(`  v${version}   data: ${home}\n`));

  if (process.env.AUTH_DISABLED === "1") console.log(yellow("  ⚠  SECURITY: sign-in is off (AUTH_DISABLED=1). Anyone who can reach this port can use and change everything.\n"));
  else if (!["127.0.0.1", "localhost", "::1"].includes(host))
    console.log(yellow(`  ⚠  SECURITY: listening on ${host}, so other devices on your network can reach it. They still need a gateway key or a sign-in.\n`));
  else console.log(dim("  🔒 Only this computer can reach it, and apps need a gateway key.\n"));

  console.log(dim("  ⏳ Starting server..."));
}

export function printReady({ url, seconds }) {
  console.log(`\n\n  ${green("✔  Gateway is running!")} ${dim(`(started in ${seconds.toFixed(1)}s)`)}\n`);
  console.log(`     ${bold("Dashboard:")}  ${url}`);
  console.log(`     ${bold("API Base:")}   ${url}/v1`);
  console.log(dim("\n     Point your tool (Cursor, Cline, Claude Code) to:"));
  console.log(`     ${yellow(`${url}/v1`)}`);
  console.log(dim("\n     Press Ctrl+C to stop\n"));
}
