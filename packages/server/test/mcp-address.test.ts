import { describe, expect, it } from "vitest";
import { isPrivateAddress } from "../src/sessions/mcp";

describe("isPrivateAddress", () => {
  it("refuses a private host in every spelling the URL parser keeps", () => {
    for (const url of [
      "http://localhost:8080/mcp",
      "http://localhost.:8080/mcp",
      "http://warehouse.internal./mcp",
      "http://10.0.0.5/mcp",
      "http://10.0.0.5./mcp",
      "http://0x7f.1/mcp",
      "http://[::1]/mcp",
      "http://[::7f00:1]/mcp",
      "http://[::ffff:10.0.0.1]/mcp",
      "http://[64:ff9b::a00:1]/mcp",
      "http://[fd00::1]/mcp",
      "http://[fe80::1]/mcp",
    ]) {
      expect([url, isPrivateAddress(url)]).toEqual([url, true]);
    }
  });

  it("lets a public host through", () => {
    for (const url of ["https://mcp.example.com/mcp", "https://mcp.example.com./mcp", "http://8.8.8.8/mcp", "http://[2001:4860:4860::8888]/mcp"]) {
      expect([url, isPrivateAddress(url)]).toEqual([url, false]);
    }
  });
});
