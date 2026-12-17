# Build context: this folder (ai-routes/). One image, one process: the api also serves the built UI.
#   docker build -t gateway-ai .
#   docker run -d --name gateway-ai -p 3000:3000 -e ADMIN_TOKEN=choose-a-long-random-string -v gateway-data:/data gateway-ai
# Or, easier: copy .env.example to .env, set ADMIN_TOKEN, then `docker compose up -d --build`.

FROM --platform=$BUILDPLATFORM node:22-alpine AS ui
WORKDIR /ui
COPY ui/package*.json ./
RUN npm ci
COPY ui/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM node:22-alpine AS api
WORKDIR /api
COPY api/package*.json ./
RUN npm ci
COPY api/ ./
RUN npm run build

FROM node:22-alpine
WORKDIR /app
LABEL org.opencontainers.image.title="Gateway" \
      org.opencontainers.image.description="Your API keys, subscriptions and free tiers behind one OpenAI-compatible endpoint" \
      org.opencontainers.image.url="https://gateway-ai.pages.dev" \
      org.opencontainers.image.documentation="https://gateway-ai.pages.dev/docs/" \
      org.opencontainers.image.source="https://github.com/iam-deepaknagaraj/gateway-ai" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    PGLITE_DIR=/data/pglite \
    MASTER_KEY_FILE=/data/master.key \
    BACKUP_DIR=/data/backups
COPY api/package*.json ./
RUN npm ci --omit=dev
COPY --from=api /api/dist ./dist
COPY api/drizzle ./drizzle
COPY --from=ui /ui/dist ./public
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD wget -qO- http://127.0.0.1:${PORT}/health || exit 1
# HOST=0.0.0.0 means ADMIN_TOKEN is mandatory (4 characters or more, longer is safer): the server refuses to start without it.
CMD ["node", "dist/index.js"]
