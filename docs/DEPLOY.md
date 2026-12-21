# Running Gateway on a server

This puts Gateway on a Linux server you control, reachable over HTTPS. It needs Docker with Compose, and a domain name that
points at the server. One person or a small team is what it is built for: run **one** copy only, since two sharing the same
data would damage the database.

## 1. Get the code and set a token

```sh
git clone https://github.com/iam-deepaknagaraj/gateway-ai.git
cd gateway-ai
cp .env.example .env
openssl rand -hex 32        # copy the result
```

In `.env` set:

```ini
ADMIN_TOKEN=<the long value you copied>
# only this machine may reach the plain port; the HTTPS proxy below is the way in
PORT=127.0.0.1:3000
```

## 2. Start it

```sh
docker compose up -d --build
docker compose ps          # wait for "healthy"
```

## 3. Put HTTPS in front

Any reverse proxy works. With [Caddy](https://caddyserver.com/docs/install), which gets the certificate itself, the whole
`/etc/caddy/Caddyfile` is:

```
gateway.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

```sh
sudo systemctl reload caddy
```

Open only ports 80 and 443 in the server's firewall. Never publish port 3000 to the internet: keys would travel unencrypted.

## 4. Create your account

Open `https://gateway.example.com`, enter the admin token once, and create your account. Turn on two-factor sign-in under
Settings. If only a few addresses should reach it, list them under Settings, Security. For those lists to see the real caller
behind the proxy, the server needs `TRUST_PROXY=1`: add `TRUST_PROXY: "1"` under `environment:` in `docker-compose.yml`.
Set it only when a proxy of your own is the sole way in.

Apps then use `https://gateway.example.com/v1` with a gateway key.

## Back up and update

The database and the encryption key live in the Docker volume. Without the key, saved provider keys cannot be read, so keep
a copy somewhere safe and private:

```sh
docker compose stop
docker compose cp gateway-ai:/data ./gateway-backup
docker compose start
```

To update:

```sh
git pull
docker compose up -d --build
```

## Without a domain

Keep `PORT=127.0.0.1:3000`, skip Caddy, and reach the server through an SSH tunnel from your own computer:

```sh
ssh -L 3000:127.0.0.1:3000 you@your-server
```

Then open `http://localhost:3000`.

## Hosted container platforms

A platform that runs a Docker image also works if it gives you a **persistent disk mounted at `/data`**, runs exactly one
instance, lets you set `ADMIN_TOKEN`, and serves HTTPS. Without the persistent disk, everything is lost at each restart.
