# Contributing

Thanks for helping. Bug reports, provider presets, translations and fixes are all welcome.

## Set up

Node.js 22 or newer, and npm (no other package manager). `api/` and `ui/` are two separate projects.

```bash
cd ui && npm install                      # once
```

```bash
cd api && npm install && npm run dev      # everything on http://localhost:3000, with hot reload
```

The database in `api/data/` is embedded. Stop the server with Ctrl+C: killing it in the middle of a write can damage the database. Never commit `api/data/` or a `.env` file.

## Rules of the code

| Topic | Rule |
|---|---|
| Form elements | Use the shadcn components. Raw `<input>`, `<button>` and the like are allowed only in `ui/src/components/ui/` |
| Styling | Tailwind, with the colour tokens in `ui/src/index.css`; check light, dark and a phone-width screen |
| Text | Write English in the code, then add the translations to `ui/src/i18n/strings.ts` |
| Database | Change `api/src/db/schema.ts`, then run `npm run db:generate` and commit the migration |
| Secrets | Never log or return a provider key |

## Before you send a change

```bash
cd api && npm run typecheck && npm test
```

```bash
cd ui && npm run lint && npm run i18n:missing && npm run build
```

Add a test when you change how the server behaves. Describe what changed and how you checked it, and add a line to [CHANGELOG.md](CHANGELOG.md).

## Versions

One number, in `MAJOR.MINOR.PATCH` form: patch for fixes, minor for new features, major for changes that break existing setups.

```bash
node scripts/version.mjs          # check that every place agrees
```

```bash
node scripts/version.mjs 1.1.0    # set it in every project, the README and the changelog
```

## Adding a provider

Add it to `api/src/providers/presets.ts`, its description and links to `preset-info.ts`, and run `npm run logos` in `ui/` for its icon. For a provider that needs no key, `npm run check:keyless` in `api/` tests it live.
