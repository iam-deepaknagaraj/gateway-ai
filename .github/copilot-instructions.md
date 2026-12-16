# Gateway (gateway-ai)

A local AI gateway: many providers behind one OpenAI-compatible endpoint. The project's id stays `ai-routes`; the name people see is Gateway.

- Two separate npm projects, `api/` (Hono, TypeScript, Drizzle with PGlite) and `ui/` (React, Vite, Tailwind, shadcn/ui). No workspaces; npm only.
- Raw `<input>`, `<button>` and other form elements are allowed only in `ui/src/components/ui/`; elsewhere use those components.
- Interface text is written in English and translated in `ui/src/i18n/strings.ts` (`npm run i18n:missing`).
- Database changes go in `api/src/db/schema.ts`, followed by `npm run db:generate`.
- Never log or return a provider key. Never commit `api/data/` or `.env` files.
- A change in behaviour comes with a test in `api/tests/`.
