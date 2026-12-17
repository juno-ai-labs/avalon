import { expect, inject, it } from "vitest";
import { createRallyServer, staticKeys } from "../src";
import { postgresStore, postgresUrl } from "../src/store/postgres";
import { API_KEY } from "./helpers/rally";

// The self-host entries' choice of database: the HYPERDRIVE binding when there is one, else DATABASE_URL.
const rally = createRallyServer({
  authenticate: staticKeys(() => API_KEY),
  upstream: () => ({ baseUrl: "http://127.0.0.1:9", apiKey: "or-test" }),
  store: (env) => postgresStore(postgresUrl(env)),
});
const create = (env: Record<string, unknown>) =>
  rally.fetch(
    new Request("http://rally.test/v1/sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }] }),
    }),
    env,
  );
const nowhere = "postgres://rally@127.0.0.1:9/none";

it("reaches Postgres through a direct DATABASE_URL", async () => {
  expect((await create({ DATABASE_URL: inject("databaseUrl") })).status).toBe(200);
});

it("prefers a Hyperdrive binding to DATABASE_URL", async () => {
  expect((await create({ HYPERDRIVE: { connectionString: inject("databaseUrl") }, DATABASE_URL: nowhere })).status).toBe(200);
});

it("names both settings when neither is set", async () => {
  const response = await create({});
  expect(response.status).toBe(500);
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe("database_not_configured");
});
