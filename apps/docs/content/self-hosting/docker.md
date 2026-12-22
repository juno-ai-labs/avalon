---
title: Docker
description: Build one image and run it anywhere, with steps for Railway and Render.
mirrors: apps/self-host/README.md
---
The `Dockerfile` at the root of the repository builds the server for Node. Each time the container starts it applies database migrations, then serves on `$PORT`.

## On any host

```bash title="Terminal"
docker build -t rally .

docker run -p 8787:8787 \
  -e DATABASE_URL="postgres://..." \
  -e RALLY_API_KEYS="rk_..." \
  -e OPENROUTER_API_KEY="sk-or-..." \
  -e RALLY_CREDENTIAL_KEY="..." \
  rally
```

```bash title="Check it"
curl http://localhost:8787/health
```

You can start several replicas at once: only one applies the migrations.

## On Railway

1. Fork the repository, then create a Railway project from your fork. Railway finds the `Dockerfile` and builds it.
2. Add a PostgreSQL database to the project.
3. In the Rally service, set `DATABASE_URL` to `${{Postgres.DATABASE_URL}}`, and set `RALLY_API_KEYS`, `OPENROUTER_API_KEY` and `RALLY_CREDENTIAL_KEY`. Railway sets `PORT`.
4. In the networking settings, generate a public domain. Set the health check path to `/health`.
5. Set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` to the time a running turn may take to finish during a deploy.

## On Render

1. Fork the repository. In Render, create a PostgreSQL database, then a Web Service from your fork with the Docker runtime.
2. Set `DATABASE_URL` to the database's internal connection string, and set `RALLY_API_KEYS`, `OPENROUTER_API_KEY` and `RALLY_CREDENTIAL_KEY`. Render sets `PORT`.
3. Set the health check path to `/health`.
4. Set `maxShutdownDelaySeconds` to the time a running turn may take to finish during a deploy.

Put the server and the database in the same region.

## Deploys without cut-off answers

When the host sends SIGTERM, the server takes no new requests, lets running turns finish, and then exits. It sets no limit of its own, so give the host a shutdown grace period as long as your longest turn.

Next, [check that it works](/docs/self-hosting#check-that-it-works).
