import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { drainNode, serveNode } from "../src/node";

let server: Server | undefined;

afterEach(async () => {
  if (server) await drainNode(server);
  server = undefined;
});

/** Sends `head` as raw HTTP and resolves with the status line, or "no answer" after `ms`. */
function rawRequest(port: number, head: string, ms = 2_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(head));
    let received = "";
    const timer = setTimeout(() => {
      socket.destroy();
      resolve("no answer");
    }, ms);
    socket.on("data", (chunk) => {
      received += chunk.toString("latin1");
      const line = received.split("\r\n")[0];
      if (received.includes("\r\n")) {
        clearTimeout(timer);
        socket.destroy();
        resolve(line!);
      }
    });
    socket.on("error", reject);
  });
}

describe("serveNode", () => {
  it("answers a request whose Host makes no URL with 400, rather than leaving the socket open", async () => {
    server = await serveNode(async () => new Response("ok"), { port: 0, hostname: "127.0.0.1" });
    const { port } = server.address() as AddressInfo;
    expect(await rawRequest(port, "GET /health HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n")).toBe("HTTP/1.1 400 Bad Request");
    expect(await rawRequest(port, "GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")).toBe("HTTP/1.1 200 OK");
  });
});
