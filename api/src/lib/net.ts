import type { Context } from "hono";
import { isIP } from "node:net";

/**
 * The caller's address. Only the socket address is trusted, unless TRUST_PROXY=1 (behind your own reverse proxy),
 * where the first X-Forwarded-For entry is used. Returns "local" when there is no socket (tests, in-process calls).
 */
export function clientIp(c: Context): string {
  if (process.env.TRUST_PROXY === "1") {
    const fwd = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    if (fwd) return normalize(fwd);
  }
  const addr = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return addr ? normalize(addr) : "local";
}

const normalize = (ip: string) => ip.replace(/^::ffff:/i, "");

export const isLocalIp = (ip: string) => ip === "local" || ip === "::1" || ip.startsWith("127.");

const v4 = (ip: string) => ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);

/** One rule: an address ("10.0.0.5", "::1") or an IPv4 range ("192.168.1.0/24"). */
export function validRule(rule: string): boolean {
  const [addr, bits, extra] = rule.trim().split("/");
  if (extra !== undefined) return false;
  if (bits === undefined) return isIP(addr) !== 0;
  return isIP(addr) === 4 && /^\d{1,2}$/.test(bits) && Number(bits) <= 32;
}

export function ipMatches(ip: string, rules: string[]): boolean {
  ip = normalize(ip);
  for (const raw of rules) {
    const [addr, bits] = raw.trim().split("/");
    if (bits === undefined) {
      if (normalize(addr).toLowerCase() === ip.toLowerCase()) return true;
    } else if (isIP(ip) === 4 && isIP(addr) === 4) {
      const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
      if (((v4(ip) & mask) >>> 0) === ((v4(addr) & mask) >>> 0)) return true;
    }
  }
  return false;
}
