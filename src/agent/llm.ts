/**
 * Minimal streaming client for the OpenAI-compatible Chat Completions API.
 * Groq, Gemini (OpenAI endpoint), OpenRouter, OpenAI, Together and local servers all speak it,
 * so the model is a configuration choice: LLM_BASE_URL, LLM_API_KEY, LLM_MODEL.
 */
import { config } from "../config.js";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  /** Provider extras (for example Gemini's thought signatures) that must be echoed back unchanged. */
  [extra: string]: unknown;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface LlmResult {
  content: string;
  toolCalls: ToolCall[];
  usage: { input: number; output: number };
}

export class LlmError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

export const llmConfigured = () => Boolean(config.llm.apiKey && config.llm.model);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  return fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.llm.apiKey}` },
    body: JSON.stringify(body),
    signal,
  });
}

export async function chatStream(opts: { messages: ChatMessage[]; tools?: ToolSpec[]; onText?: (delta: string) => void; signal?: AbortSignal }): Promise<LlmResult> {
  if (!llmConfigured()) throw new LlmError("No LLM configured. Set LLM_API_KEY and LLM_MODEL (and LLM_BASE_URL if you are not on Groq).");
  const base: Record<string, unknown> = {
    model: config.llm.model,
    messages: opts.messages,
    temperature: config.llm.temperature,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (opts.tools?.length) {
    base.tools = opts.tools;
    base.tool_choice = "auto";
  }

  let res: Response | null = null;
  let body = base;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await post(body, opts.signal);
    if (res.ok) break;
    const text = await res.text().catch(() => "");
    // Some gateways reject stream_options; retry once without it.
    if (res.status === 400 && "stream_options" in body && /stream_options|include_usage|unknown|unrecognized|extra/i.test(text)) {
      const { stream_options, ...rest } = body;
      body = rest;
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 20) * 1000 : 800 * 2 ** attempt);
      continue;
    }
    throw new LlmError(`LLM request failed (${res.status}): ${text.slice(0, 300)}`, res.status);
  }
  if (!res?.ok || !res.body) throw new LlmError("LLM request failed: no response body");

  let content = "";
  const calls: ToolCall[] = [];
  const usage = { input: 0, output: 0 };
  const decoder = new TextDecoder();
  let buffer = "";

  const handle = (payload: string) => {
    if (!payload || payload === "[DONE]") return;
    let chunk: any;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return;
    }
    if (chunk.error) throw new LlmError(`LLM stream error: ${JSON.stringify(chunk.error).slice(0, 300)}`);
    if (chunk.usage) {
      usage.input = chunk.usage.prompt_tokens ?? usage.input;
      usage.output = chunk.usage.completion_tokens ?? usage.output;
    }
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) return;
    if (typeof delta.content === "string" && delta.content) {
      content += delta.content;
      opts.onText?.(delta.content);
    }
    for (const [i, tc] of (delta.tool_calls ?? []).entries()) {
      // Providers differ: some stream arguments in pieces keyed by index, some send whole calls without an index.
      const idx: number = typeof tc.index === "number" ? tc.index : tc.id ? calls.length : Math.max(calls.length - 1, i);
      const cur = (calls[idx] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
      for (const [k, v] of Object.entries(tc)) if (!["index", "id", "type", "function"].includes(k)) cur[k] = v;
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.function.name = tc.function.name;
      if (typeof tc.function?.arguments === "string") cur.function.arguments += tc.function.arguments;
    }
  };

  for await (const part of res.body as any as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(part, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("data:")) handle(line.slice(5).trim());
    }
  }
  if (buffer.trim().startsWith("data:")) handle(buffer.trim().slice(5).trim());

  const toolCalls = calls
    .filter((c) => c && c.function.name)
    .map((c, i) => ({ ...c, id: c.id || `call_${Date.now().toString(36)}_${i}`, function: { name: c.function.name, arguments: c.function.arguments || "{}" } }));
  return { content, toolCalls, usage };
}

export function costUsd(usage: { input: number; output: number }): number {
  return (usage.input * config.llm.priceInPerM + usage.output * config.llm.priceOutPerM) / 1_000_000;
}
