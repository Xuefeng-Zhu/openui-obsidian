import type { OpenUISettings } from "./settings";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface CompletionEvent {
  error?: unknown;
  choices?: { delta?: { content?: unknown }; finish_reason?: string | null }[];
}

export class IncompleteCompletion extends Error {
  constructor(readonly finishReason: string | null, detail?: string) {
    super(detail ?? (finishReason === "length" ? "token limit"
      : finishReason === "content_filter" ? "content filter"
      : finishReason === null ? "stream ended before completion"
      : "unexpected provider finish reason"));
  }
}

function errorMessage(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "message" in value && typeof value.message === "string") {
    return value.message;
  }
  return "";
}

export function safeErrorMessage(error: unknown, apiKey: string) {
  const message = errorMessage(error) || "The request failed.";
  return apiKey ? message.replaceAll(apiKey, "[redacted]") : message;
}

/** Decode SSE data events and leave comments, heartbeats and other fields to the transport. */
export async function* sseData(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const data: string[] = [];
  let line = "";
  let afterCR = false;
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
    while (true) {
      const { value, done } = await reader.read();
      if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      const chunk = decoder.decode(value, { stream: !done });
      for (const char of chunk) {
        if (afterCR) {
          afterCR = false;
          if (char === "\n") continue;
        }
        if (char !== "\r" && char !== "\n") {
          line += char;
          continue;
        }
        afterCR = char === "\r";
        if (!line && data.length) yield data.splice(0).join("\n");
        else if (line === "data") data.push("");
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        line = "";
      }
      if (done) {
        if (line === "data") data.push("");
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        if (data.length) yield data.join("\n");
        return;
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    reader.releaseLock();
  }
}

export async function* streamCompletion(
  settings: OpenUISettings,
  messages: readonly ChatMessage[],
  signal: AbortSignal,
  request: typeof fetch = globalThis.fetch,
) {
  if (!request) throw new Error("Streaming fetch is unavailable on this device.");
  const url = new URL(settings.baseUrl);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Enter an HTTP or HTTPS base URL without credentials, query, or fragment.");
  }
  if (!settings.apiKey && url.hostname === new URL("https://api.tokenfactory.nebius.com").hostname) {
    throw new Error("Set your Nebius API key in OpenUI settings.");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/chat/completions";
  const response = await request(url.href, {
    method: "POST",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json",
      ...(settings.apiKey && { Authorization: "Bearer " + settings.apiKey }),
    },
    body: JSON.stringify({
      model: settings.model, temperature: settings.temperature, max_tokens: settings.maxTokens,
      messages, stream: true,
    }),
    signal,
    redirect: "error",
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const detail = errorMessage(body?.error ?? body);
    throw new Error("HTTP " + response.status + (detail ? " — " + safeErrorMessage(detail, settings.apiKey) : ""));
  }
  if (!response.body) throw new Error("The endpoint returned no response stream.");
  if (response.headers.get("content-type")?.includes("application/json")) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ? safeErrorMessage(body.error, settings.apiKey) : "The endpoint returned JSON instead of a stream.");
  }
  let finishReason: string | null = null;
  for await (const payload of sseData(response.body, signal)) {
    if (!payload.trim()) continue;
    if (payload.trim() === "[DONE]") break;
    let event: CompletionEvent;
    try {
      event = JSON.parse(payload);
    } catch {
      throw new Error("The endpoint sent an invalid streaming event.");
    }
    if (event?.error) throw new Error(safeErrorMessage(event.error, settings.apiKey));
    const choice = event?.choices?.[0];
    if (choice?.finish_reason && (finishReason === null || finishReason === "stop")) {
      finishReason = choice.finish_reason;
    }
    if (typeof choice?.delta?.content === "string" && choice.delta.content) yield choice.delta.content;
  }
  if (finishReason !== "stop") throw new IncompleteCompletion(finishReason);
}
