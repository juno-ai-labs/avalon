import { inject } from "vitest";
import { Rally } from "../../src/index";

/** A client for the test server this run started. */
export function testClient(apiKey?: string): Rally {
  const server = inject("rally");
  return new Rally({ baseURL: server.url, apiKey: apiKey ?? server.apiKey });
}

/** Collects an async iterable into an array. */
export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) items.push(item);
  return items;
}
