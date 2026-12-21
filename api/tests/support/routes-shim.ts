/**
 * The gateway still routes a model name to an ordered list of models (the "auto" route is one), but there is no admin
 * endpoint for making routes any more. Tests of the routing engine set routes up through this shim: it answers
 * /api/routes requests straight from the database and passes everything else to the real app.
 */
import { eq } from "drizzle-orm";

type App = { request: (input: string | Request | URL, init?: RequestInit, ...rest: never[]) => Response | Promise<Response> };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function withRoutes<T extends App>(app: T): T {
  const real = app.request.bind(app);
  const handle = async (input: string | Request | URL, init?: RequestInit, ...rest: never[]): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname;
    const m = url.split("?")[0]!.match(/^\/api\/routes(?:\/(\d+))?$/);
    if (!m) return real(input, init, ...rest);
    const { db } = await import("../../src/db/client.js");
    const { accountModels, accounts, routes, routeTargets } = await import("../../src/db/schema.js");
    const { clearRouteDefaults } = await import("../../src/routes/v1.js");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const id = m[1] ? Number(m[1]) : null;
    const withTargets = async () => {
      const [rs, ts, checks, accs] = await Promise.all([
        db.select().from(routes).orderBy(routes.id),
        db.select().from(routeTargets).orderBy(routeTargets.position),
        db.select({ accountId: accountModels.accountId, model: accountModels.model, status: accountModels.agentStatus, note: accountModels.agentNote }).from(accountModels),
        db.select({ id: accounts.id, providerId: accounts.providerId }).from(accounts),
      ]);
      const agentOf = (t: (typeof ts)[number]) => {
        const found = checks.filter((x) => x.model === t.upstreamModel && x.status && accs.some((a) => a.id === x.accountId && a.providerId === t.providerId && (t.accountId == null || a.id === t.accountId)));
        const best = found.find((x) => x.status === "ok") ?? found[0];
        return best ? { status: best.status, note: best.note } : null;
      };
      return rs.map((r) => ({ ...r, targets: ts.filter((t) => t.routeId === r.id).map((t) => ({ ...t, agent: agentOf(t) })) }));
    };
    if (method === "GET" && id == null) return json(await withTargets());
    if (method === "POST" && id == null) {
      const { targets = [], ...r } = body as { targets?: { providerId: number; upstreamModel: string; accountId?: number | null }[] } & Record<string, unknown>;
      const [route] = await db.insert(routes).values(r as never).returning().catch(() => []);
      if (!route) return json({ error: "alias already exists" }, 409);
      if (targets.length) await db.insert(routeTargets).values(targets.map((t, i) => ({ accountId: null, ...t, routeId: route.id, position: i })));
      clearRouteDefaults();
      return json(route, 201);
    }
    if (method === "PATCH" && id != null) {
      const { targets, ...rest } = body as { targets?: { providerId: number; upstreamModel: string; accountId?: number | null }[] } & Record<string, unknown>;
      if (Object.keys(rest).length) await db.update(routes).set(rest as never).where(eq(routes.id, id));
      if (targets) {
        await db.delete(routeTargets).where(eq(routeTargets.routeId, id));
        await db.insert(routeTargets).values(targets.map((t, i) => ({ accountId: null, ...t, routeId: id, position: i })));
      }
      clearRouteDefaults();
      const [row] = await db.select().from(routes).where(eq(routes.id, id));
      return row ? json(row) : json({ error: "not found" }, 404);
    }
    if (method === "DELETE" && id != null) {
      await db.delete(routes).where(eq(routes.id, id));
      return new Response(null, { status: 204 });
    }
    return real(input, init, ...rest);
  };
  return new Proxy(app, { get: (t, k) => (k === "request" ? handle : Reflect.get(t, k)) });
}
