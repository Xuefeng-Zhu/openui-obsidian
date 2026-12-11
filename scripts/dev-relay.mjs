// Local development only. Electron calls this loopback server and Node uses the VM's HTTPS proxy.
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const port = Number(process.env.RELAY_PORT ?? 8787);
const key = process.env.NEBIUS_API_KEY?.trim();
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid RELAY_PORT.");
if (!key) throw new Error("Set NEBIUS_API_KEY in the relay process environment.");

const origin = "app://obsidian.md";
const path = "/v1/chat/completions";
const upstream = "https://api.tokenfactory.nebius.com" + path;

createServer(async (request, response) => {
  if (request.headers.host !== "127.0.0.1:" + port || request.headers.origin !== origin) {
    response.writeHead(403).end();
    return;
  }
  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Vary", "Origin");
  if (request.url !== path) {
    response.writeHead(404).end();
    return;
  }
  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Private-Network": "true",
    }).end();
    return;
  }
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST, OPTIONS" }).end();
    return;
  }

  const controller = new AbortController();
  response.once("close", () => {
    if (!response.writableFinished) controller.abort();
  });
  try {
    // The VM's proxy expects a length for the JSON request. Only the response streams.
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 1024 * 1024) {
        response.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const result = await fetch(upstream, {
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: Buffer.concat(chunks, size),
      redirect: "error",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
    });
    response.writeHead(result.status, {
      "Content-Type": result.headers.get("content-type") ?? "application/json",
      "Cache-Control": "no-store",
    });
    if (result.body) await pipeline(Readable.fromWeb(result.body), response);
    else response.end();
  } catch {
    if (response.headersSent || response.destroyed) response.destroy();
    else response.writeHead(502, { "Content-Type": "application/json" })
      .end(JSON.stringify({ error: { message: "The development relay could not reach Nebius." } }));
  }
}).listen(port, "127.0.0.1", () => {
  console.log("Nebius development relay listening at http://127.0.0.1:" + port + "/v1");
});
