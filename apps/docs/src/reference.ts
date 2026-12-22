import { FIELDS } from "./fields";
import { escapeHtml } from "./html";

/** Endpoint pages, from the OpenAPI document the server is built from. */

export interface Schema {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  $ref?: string;
}

interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  schema: Schema;
}

interface Operation {
  operationId: string;
  parameters?: Parameter[];
  requestBody?: { content: { "application/json": { schema: Schema } } };
}

export interface OpenApi {
  paths: Record<string, Record<string, Operation> & { parameters?: Parameter[] }>;
  components: { schemas: Record<string, Schema> };
}

export interface Field {
  name: string;
  type: string;
  required: boolean;
  /** Markdown. */
  description: string;
  children: Field[];
  /** One shape of a union, named by its `type`. */
  variant?: boolean;
}

export interface Endpoint {
  method: string;
  path: string;
  groups: { title: string; fields: Field[] }[];
}

export function typeName(schema: Schema): string {
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return "enum";
  if (schema.anyOf) return [...new Set(schema.anyOf.map(typeName))].join(" or ");
  if (schema.oneOf) return "object";
  if (Array.isArray(schema.type)) return schema.type.join(" or ");
  if (schema.type === "array") return schema.items ? `array of ${typeName(schema.items).replace(/^(\w+)$/u, "$1s")}` : "array";
  return schema.type ?? "any";
}

/** Reads field descriptions and remembers which were used, so one for a field that is gone fails the build. */
export class Descriptions {
  private readonly used = new Set<string>();

  constructor(private readonly fields: Record<string, string> = FIELDS) {}

  /** `CreateSession.agent.model` is looked up whole, then by ever shorter tails: `agent.model`, `model`. */
  for(path: string): string {
    const parts = path.split(".");
    for (let index = 0; index < parts.length; index += 1) {
      const key = parts.slice(index).join(".");
      if (key in this.fields) {
        this.used.add(key);
        return this.fields[key]!;
      }
    }
    throw new Error(`The API field ${path} has no description. Add one to apps/docs/src/fields.ts.`);
  }

  unused(): string[] {
    return Object.keys(this.fields).filter((key) => !this.used.has(key));
  }
}

function describe(schema: Schema, description: string): string {
  const notes = [description];
  if (schema.enum) notes.push(`One of ${schema.enum.map((value) => `\`${String(value)}\``).join(", ")}.`);
  if (schema.default !== undefined) notes.push(`Default \`${String(schema.default)}\`.`);
  return notes.join(" ");
}

function objectFields(schema: Schema, path: string, descriptions: Descriptions): Field[] {
  return Object.entries(schema.properties ?? {}).map(([name, child]) => {
    const here = `${path}.${name}`;
    const inner = [child, child.items ?? {}, ...(child.anyOf ?? [])];
    const variants = inner.flatMap((option) => option.oneOf ?? []).map((variant): Field => {
      const type = String(variant.properties?.type?.const);
      return { name: type, type: "object", required: false, variant: true, description: descriptions.for(type), children: objectFields(variant, type, descriptions) };
    });
    return {
      name,
      type: typeName(child),
      required: schema.required?.includes(name) ?? false,
      description: describe(child, descriptions.for(here)),
      children: [...variants, ...inner.flatMap((option) => objectFields(option, here, descriptions))],
    };
  });
}

export function schemaFields(api: OpenApi, name: string, descriptions: Descriptions): Field[] {
  const schema = api.components.schemas[name];
  if (!schema) throw new Error(`The OpenAPI document has no schema ${name}.`);
  return objectFields(schema, name, descriptions);
}

export function operationIds(api: OpenApi): string[] {
  return Object.values(api.paths).flatMap((methods) => (Object.values(methods) as Partial<Operation>[]).flatMap(({ operationId }) => operationId ?? []));
}

export function findEndpoint(api: OpenApi, operationId: string, descriptions: Descriptions): Endpoint {
  for (const [path, { parameters: shared = [], ...methods }] of Object.entries(api.paths)) {
    for (const [method, operation] of Object.entries(methods) as [string, Operation][]) {
      if (operation.operationId !== operationId) continue;
      const parameters = [...shared, ...(operation.parameters ?? [])];
      const group = (place: string) => parameters.filter((parameter) => parameter.in === place).map((parameter): Field => ({
        name: parameter.name,
        type: typeName(parameter.schema),
        required: parameter.required ?? false,
        description: describe(parameter.schema, descriptions.for(parameter.name)),
        children: [],
      }));
      const body = operation.requestBody?.content["application/json"].schema.$ref?.split("/").at(-1);
      return {
        method: method.toUpperCase(),
        path,
        groups: [
          { title: "Path parameters", fields: group("path") },
          { title: "Query parameters", fields: group("query") },
          { title: "Body parameters", fields: body ? schemaFields(api, body, descriptions) : [] },
        ].filter(({ fields }) => fields.length > 0),
      };
    }
  }
  throw new Error(`The OpenAPI document has no operation ${operationId}.`);
}

export function fieldsHtml(fields: Field[], inline: (markdown: string) => string, parent = ""): string {
  const rows = fields.map((field) => {
    const name = field.variant ? "" : `<span class="path">${escapeHtml(parent)}</span>`;
    const children = field.children.length === 0
      ? ""
      : `<details class="children"${field.variant ? " open" : ""}><summary>${field.children[0]!.variant ? "Event types" : "Fields"}</summary>${fieldsHtml(field.children, inline, field.variant || field.children[0]!.variant ? "" : `${parent}${field.name}.`)}</details>`;
    return `<li class="field${field.variant ? " variant" : ""}"><p class="field-head"><code>${name}${escapeHtml(field.name)}</code>${field.variant ? "" : `<span class="type">${escapeHtml(field.type)}</span>`}${field.required ? '<span class="required">Required</span>' : ""}</p><div class="field-text">${inline(field.description)}</div>${children}</li>`;
  });
  return `<ul class="fields">${rows.join("")}</ul>`;
}

export function fieldsMarkdown(fields: Field[], indent = ""): string {
  return fields.map((field) => `${indent}- \`${field.name}\` (${field.type}${field.required ? ", required" : ""}): ${field.description}${field.children.length > 0 ? `\n${fieldsMarkdown(field.children, `${indent}  `)}` : ""}`).join("\n");
}
