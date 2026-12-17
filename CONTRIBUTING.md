# Contributing

Thanks for helping. Bug reports, provider presets, translations and fixes are all welcome.

## Run it locally

Node.js 22 or newer, and npm (no other package manager). `api/` and `ui/` are two separate projects.

Install once:

```bash
git clone https://github.com/iam-deepaknagaraj/gateway-ai.git
cd gateway-ai
npm --prefix api install
npm --prefix ui install
```

Then one command runs everything, API and interface, on `http://localhost:3000` with hot reload:

```bash
npm --prefix api run dev
```

A change to the interface shows at once. After a change to the server, stop it and start it again. To run the two apart instead, use `npm run dev:api` in `api/` and `npm run dev` in `ui/` (interface on `:5173`).

The database in `api/data/` is embedded. Stop the server with Ctrl+C: killing it in the middle of a write can damage the database. Never commit `api/data/` or a `.env` file. An installed `gateway-ai` keeps its own data in `~/.gateway-ai`, so the two don't mix.

To try the npm package as a user gets it:

```bash
node scripts/pack.mjs
```

```bash
npm install -g ./release/gateway-ai-1.0.1.tgz   # the file name has the current version
```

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

## Releases

Every push to `main`, a merged pull request included, is checked and then released by `.github/workflows/release.yml`:

| Step | Result |
|---|---|
| Version | The one in `api/package.json` if npm doesn't have it, otherwise the next patch number |
| npm | [`gateway-ai`](https://www.npmjs.com/package/gateway-ai) |
| GitHub | A tag and release `v<version>`, and the package `@iam-deepaknagaraj/gateway-ai` |
| Container | `ghcr.io/iam-deepaknagaraj/gateway-ai` |
| Docker Hub | [`thedeepaknagaraj/gateway-ai`](https://hub.docker.com/r/thedeepaknagaraj/gateway-ai), needs the setup below. Its page is `docs/DOCKER_HUB.md` |

The workflow commits the new version back to `main`, so **run `git pull` before your next change**.

For a minor or major release (new features, or changes that break existing setups), set the number in your pull request and write its changelog section:

```bash
node scripts/version.mjs 1.1.0
```

Without that, the changelog section is written from your commit messages, so make them say what changed.

### Publishing to Docker Hub (maintainers)

The container job also pushes the same multi-architecture image to Docker Hub when two settings exist. Without them it only pushes to GitHub's registry and says so in the run log.

| Where | Name | Value |
|---|---|---|
| Docker Hub | Access token | Account settings, Personal access tokens. Read & Write publishes the image; Read, Write & Delete also lets the pipeline update the Docker Hub page from `docs/DOCKER_HUB.md` |
| GitHub, Settings, Secrets and variables, Actions, Secrets | `DOCKERHUB_TOKEN` | The access token |
| GitHub, same page, Variables | `DOCKERHUB_USERNAME` | Your Docker Hub user or organization name |

The image is then `<DOCKERHUB_USERNAME>/gateway-ai`, tagged with the version and `latest`.

## Adding a provider

Add it to `api/src/providers/presets.ts`, its description and links to `preset-info.ts`, and run `npm run logos` in `ui/` for its icon. For a provider that needs no key, `npm run check:keyless` in `api/` tests it live.
