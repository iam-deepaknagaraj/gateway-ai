# Gateway

Gateway is a free, self-hosted AI gateway that puts your API keys, subscriptions and free tiers behind one OpenAI-compatible endpoint. Your tools talk to one address, and when a model is busy, rate limited or down, the next one answers.

## Quick start

```bash
docker run -d \
  --name gateway-ai \
  --restart unless-stopped \
  -p 3000:3000 \
  -e ADMIN_TOKEN=choose-a-long-random-string \
  -v gateway-data:/data \
  thedeepaknagaraj/gateway-ai:latest
```

Open the dashboard at `http://localhost:3000`, create your admin account (the `ADMIN_TOKEN` is asked once as the setup token), add a provider, then create a gateway key on the Connect page. Point your tools at `http://localhost:3000/v1`.

To use another port on your computer, change the **left** number: `-p 3001:3000` serves it at `http://localhost:3001`.

## Settings

| Variable | Default | Use |
|---|---|---|
| `ADMIN_TOKEN` | none, **required** | At least 4 characters, longer and random is safer. Asked once when you create the first admin account, and it also works as an admin password for scripts. |
| `MASTER_KEY` | a key file in `/data` | 64 hex characters that encrypt your provider keys. Back it up. |
| `BACKUP_KEEP` | `7` | Daily copies of your settings to keep, `0` turns it off. |
| `KEYLESS_PROVIDERS` | asked | `yes` or `no`: use the free providers that need no key. Empty: asked when you create the admin account. |
| `LOG_RETENTION_DAYS` | `30` | How long request logs are kept. |

## Data

Everything lives in `/data`: the database, the encryption key and the daily backups. Keep it in a volume, as above, so updating or removing the container leaves it alone. To start over, run `docker rm -f gateway-ai` and then `docker volume rm gateway-data`.

## Tags

`latest` follows the newest release. Pin an exact version tag such as `1.0.8` in production. Every tag is a multi-platform image for `linux/amd64` and `linux/arm64`.

## Where Gateway is published

- Docker Hub `thedeepaknagaraj/gateway-ai`
- GitHub Container Registry `ghcr.io/iam-deepaknagaraj/gateway-ai`
- npm `gateway-ai` (`npm install -g gateway-ai`, then `gateway-ai`)

## Links

- [Website](https://gateway-ai.pages.dev)
- [Guide](https://github.com/iam-deepaknagaraj/gateway-ai/blob/main/docs/GUIDE.md)
- [Source code](https://github.com/iam-deepaknagaraj/gateway-ai)
- [Issues](https://github.com/iam-deepaknagaraj/gateway-ai/issues)
- [MIT license](https://github.com/iam-deepaknagaraj/gateway-ai/blob/main/LICENSE)
