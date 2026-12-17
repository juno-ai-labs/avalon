# The Rally server on Node, for any host that runs a container (Railway,
# Render, Fly.io, your own). It applies the database migrations, then serves
# on $PORT (8787 if unset). Set DATABASE_URL, RALLY_API_KEYS,
# OPENROUTER_API_KEY and RALLY_CREDENTIAL_KEY; apps/self-host/README.md has
# the rest. Code Mode needs Cloudflare's Worker Loader and is off on Node.

FROM node:22-slim AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter @rally/self-host... \
 && pnpm --filter @rally/self-host build:node

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production RALLY_MIGRATIONS_DIR=/app/migrations
COPY --from=build /repo/apps/self-host/dist/node/ ./
COPY --from=build /repo/packages/server/migrations/ ./migrations/
USER node
EXPOSE 8787
# exec, so the server gets the host's SIGTERM and lets running turns finish.
CMD ["sh", "-c", "node migrate.mjs && exec node node.mjs"]
