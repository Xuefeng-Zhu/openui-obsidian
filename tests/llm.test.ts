import { describe, expect, it, vi } from "vitest";
import { sseData, streamCompletion } from "../src/llm";
import { defaultSettings } from "../src/settings";

async function collect<T>(source: AsyncIterable<T>) {
  const values: T[] = [];
  for await (const value of source) values.push(value);
  return values;
}

const encoder = new TextEncoder();
const signal = () => new AbortController().signal;
const settings = { ...defaultSettings, apiKey: "test-secret" };

describe("chat completion streaming", () => {
  it("decodes split UTF-8, every newline form, multi-line data, and keepalives", async () => {
    const bytes = encoder.encode(": ping\r\nid: 1\r\ndata: α\r\ndata: 🙂\r\n\r\nevent: other\rdata: second\r\rdata:final");
    const response = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    expect(await collect(sseData(response, signal()))).toEqual(["α\n🙂", "second", "final"]);
    expect(response.locked).toBe(false);
  });

  it("sends OpenAI-compatible parameters, ignores reasoning, and stops at DONE", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response([
      ": ping\n\n", 'data: {"choices":[{"delta":{"reasoning_content":"private"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"root = "},"finish_reason":"stop"}]}\n\n', "data: [DONE]\n\n", "data: broken\n\n",
    ].join("")));
    const messages = [{ role: "user", content: "Build a UI" }] as const;
    expect(await collect(streamCompletion(settings, messages, signal(), request))).toEqual(["root = "]);
    const [url, options] = request.mock.calls[0];
    expect(url).toBe(settings.baseUrl + "/chat/completions");
    expect(options?.headers).toMatchObject({ Authorization: "Bearer test-secret" });
    expect(JSON.parse(String(options?.body))).toEqual({
      model: settings.model, temperature: settings.temperature, max_tokens: settings.maxTokens, stream: true, messages,
    });
  });

  it.each([
    [new Response('{"error":{"message":"invalid test-secret"}}', { status: 401 }), "HTTP 401 — invalid [redacted]"],
    [new Response('{"error":{"message":"busy"}}', { headers: { "Content-Type": "application/json" } }), "busy"],
    [new Response('data: {"error":{"message":"overloaded"}}\n\n'), "overloaded"],
    [new Response("data: {\n\n"), "invalid streaming event"],
    [new Response(": keepalive\n\n"), "ended before completion"],
  ])("reports provider and transport failures", async (response, message) => {
    await expect(collect(streamCompletion(settings, [], signal(), async () => response))).rejects.toThrow(message);
  });

  it("cancels a pending read and releases the reader", async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const result = collect(streamCompletion(settings, [], controller.signal, async () => new Response(body)));
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(body.locked).toBe(true));
    controller.abort();
    await rejected;
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });
});
