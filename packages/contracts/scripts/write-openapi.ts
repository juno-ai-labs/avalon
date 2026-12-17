import { readFileSync, writeFileSync } from "node:fs";
import { buildOpenApi } from "../src/openapi";

/** Writes openapi.json beside package.json, for client generators and the docs. */
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const target = new URL("../openapi.json", import.meta.url);
writeFileSync(target, `${JSON.stringify(buildOpenApi(version), null, 2)}\n`);
console.log(`Wrote ${target.pathname}`);
