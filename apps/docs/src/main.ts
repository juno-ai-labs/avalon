import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { writeSite } from "./build";

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const website = at("../console/public");
const pages = await writeSite({
  content: at("content"),
  samples: at("samples"),
  assets: at("assets"),
  website,
  repository: at("../.."),
  openapi: JSON.parse(await readFile(at("../../packages/contracts/openapi.json"), "utf8")),
}, `${website}/docs`);
console.log(`Wrote ${pages} files to apps/console/public/docs`);
