# --- build stage ---
# Node 22+ required: Baileys v7 needs native global WebSocket (stable since 22).
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# --- runtime stage ---
FROM node:22-slim
# tini ensures SIGTERM reaches Node -> graceful sock.end() on `docker compose`
# stop/redeploy (never logout(), so a restart does not require re-pairing).
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# Least privilege: the worker writes nothing to disk (auth state lives in
# Supabase, logs go to stdout), so it runs as the image's unprivileged user.
USER node
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/main.js"]
