# Gateway

**One address. Every model you have.**

Gateway puts your API keys, subscriptions and free tiers behind **one OpenAI-compatible endpoint**. When a model is busy, rate limited or down, the next one answers, and the conversation carries on. It runs on your own computer or server, and your provider keys stay encrypted there.

![The Gateway dashboard](https://raw.githubusercontent.com/iam-deepaknagaraj/gateway-ai/main/docs/screenshots/dashboard.webp)

## Quick start

```bash
docker run -d --name gateway-ai -p 3000:3000 \
  -e ADMIN_TOKEN=choose-a-long-random-string \
  -v gateway-data:/data \
  thedeepaknagaraj/gateway-ai:latest
```

1. Open http://localhost:3000. For another port on your computer change the **left** number: `-p 3001:3000` is http://localhost:3001.
2. Create your admin account. The `ADMIN_TOKEN` you chose is asked once, as the setup token.
3. Add a provider, let the routes form, then create a gateway key on the Connect page.
4. Point your tool at `http://localhost:3000/v1` with that key and the model name `auto`.

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ar-YOUR_GATEWAY_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Hello"}]}'
```

## Docker Compose

```yaml
services:
  gateway-ai:
    image: thedeepaknagaraj/gateway-ai:latest
    container_name: gateway-ai
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      ADMIN_TOKEN: ${ADMIN_TOKEN:?set a long random string}
    volumes:
      - gateway-data:/data
    extra_hosts:
      - "host.docker.internal:host-gateway"

volumes:
  gateway-data:
```

To reach Ollama or LM Studio on your computer from inside the container, use `http://host.docker.internal:11434/v1` as the base URL instead of `localhost`.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `ADMIN_TOKEN` | none, **required** | A random string of **16 or more characters**. Asked once when you create the first admin account, and it also works as an admin password for scripts. The container refuses to start without a long enough one |
| `PORT` | `3000` | Port inside the container. Usually leave it and change the left number of `-p` instead |
| `MASTER_KEY` | a file in `/data` | 64 hex characters that encrypt your provider keys. Leave empty and a key file is created in the volume. Back it up |
| `LOG_RETENTION_DAYS` | `30` | How long request logs are kept |
| `MODEL_SYNC_MINUTES` | `30` | How often model lists are refreshed |
| `MODEL_CHECK_MINUTES` | `60` | How often models are tested |
| `BACKUP_KEEP` | `7` | Daily copies of your settings to keep, `0` turns it off |

## Data

| Path | Holds |
|---|---|
| `/data/pglite` | The database |
| `/data/master.key` | The encryption key, when `MASTER_KEY` is not set |
| `/data/backups` | Daily backups of your settings |

Keep `/data` in a volume, as in the examples, so updating or removing the container leaves your data alone.

To start over from scratch, remove the container and then its volume (this deletes everything, including the encryption key):

```bash
docker rm -f gateway-ai
docker volume rm gateway-data
```

## Tags and platforms

| Tag | Meaning |
|---|---|
| `latest` | The newest release |
| `1.0.7` and other version numbers | That exact release |

Every tag is built for `linux/amd64` and `linux/arm64`, so it runs on Intel and AMD computers, Apple silicon Macs and ARM servers.

The image has a health check on `/health`. To update: `docker pull thedeepaknagaraj/gateway-ai:latest`, then recreate the container with the same volume.

## Also available as

| Where | How |
|---|---|
| npm | `npm install -g gateway-ai`, then `gateway-ai` |
| GitHub registry | `ghcr.io/iam-deepaknagaraj/gateway-ai` |

## Links

- Website: https://gateway-ai.pages.dev
- Source code and issues: https://github.com/iam-deepaknagaraj/gateway-ai
- Guide: https://github.com/iam-deepaknagaraj/gateway-ai/blob/main/docs/GUIDE.md
- Security: https://github.com/iam-deepaknagaraj/gateway-ai/blob/main/SECURITY.md

MIT license.
