# Security

## Supported versions

Fixes go into the latest version only. Update with `npm update -g gateway-ai`.

## Reporting a problem

Please do not open a public issue for a security problem. Report it privately: on the repository's **Security** tab choose **Report a vulnerability**. Say which version you use, what happens and how to reproduce it. Do not include real provider keys, gateway keys or your database.

## How Gateway protects you

| Area | Protection |
|---|---|
| Network | Listens on `127.0.0.1` by default, and refuses any other address unless `ADMIN_TOKEN` is set |
| Provider keys | AES-256-GCM encrypted in the database; the API returns only details about them |
| Sign-in | Passwords hashed with scrypt, optional two-factor, lockout after 5 failed attempts |
| Sessions | Stored only as hashes, expire after 30 days, can be revoked on the Profile page |
| Gateway keys | Stored as hashes, shown once, can carry limits and an expiry date |
| Browsers | Only localhost and the sites you list may call the gateway |

## What you should do

- Back up `master.key` (or `MASTER_KEY`) with the database, and keep both private. They are in `~/.gateway-ai/data` for an npm install, `api/data` when run from the source, and `/data` in Docker.
- Put HTTPS in front of it before using it from another computer or phone (`TLS_CERT`, `TLS_KEY`).
- Provider terms differ. Check that your use of a free tier or subscription through a gateway is allowed.
