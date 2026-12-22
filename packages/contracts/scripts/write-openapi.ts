import { writeFileSync } from "node:fs";
import { buildOpenApi, RALLY_API_VERSION } from "../src/openapi";

/** Writes openapi.json beside package.json, for client generators and the docs. A running server also serves it at /openapi.json. */
const target = new URL("../openapi.json", import.meta.url);
writeFileSync(target, `${JSON.stringify(buildOpenApi(RALLY_API_VERSION), null, 2)}\n`);
console.log(`Wrote ${target.pathname}`);
