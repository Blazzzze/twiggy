/**
 * Genie: Twiggy's own agent. It talks to the exact same MCP server external assistants use
 * (through an in-process MCP client), so there is one tool surface and one set of rules.
 *
 * What the model may NOT do is decided here, in code:
 *  - place_order is never offered to the model. The runtime calls it, and only when the user
 *    replies with a plain yes to a preview shown in the previous turn.
 *  - Orders that need a second confirmation get a second, code-written question.
 *  - A spending limit the user states ("under 300") is remembered for the conversation and
 *    put on every preview_order by the runtime, so a later "make it two" cannot break it.
 *  - Tool results are passed to the model as data; restaurant text is already sanitised.
 */
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { config } from "../config.js";
import { getDb, j } from "../db/index.js";
import { AppError } from "../errors.js";
import { buildMcpServer } from "../mcp/tools.js";
import { getCart, type CartView } from "../services/cart.js";
import { usuals } from "../services/orders.js";
import { getUser, type User } from "../services/users.js";
import { isAffirmative } from "./affirm.js";
import { parseSpendLimit } from "./limit.js";
import { chatStream, costUsd, llmConfigured, type ChatMessage, type ToolCall, type ToolSpec } from "./llm.js";
import { buildSystemPrompt } from "./prompt.js";

export type GenieEvent =
  | { type: "conversation"; conversation_id: string }
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; name: string; args: unknown; by: "model" | "runtime" }
  | { type: "tool_result"; id: string; name: string; ok: boolean; ms: number; result: unknown }
  | { type: "cart"; cart: CartView }
  | { type: "preview"; preview: any }
  | { type: "order"; order: any }
  | { type: "error"; message: string }
  | { type: "done"; stats: TurnStats };

export interface TurnStats {
  conversation_id: string;
  tool_calls: number;
  llm_calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  latency_ms: number;
  awaiting_confirmation: boolean;
  order_id: string | null;
}

interface Pending {
  confirmation_id: string;
  total: number;
  requires_reconfirmation: boolean;
  stage: "first" | "second";
}

interface ConversationState {
  pending: Pending | null;
  /** Order-total limit the user stated in this conversation, enforced on every preview. */
  max_total: number | null;
}

const freshState = (): ConversationState => ({ pending: null, max_total: null });

/** Tools the model never sees. The runtime owns checkout. */
const RUNTIME_ONLY = new Set(["place_order"]);
const CART_MUTATING = new Set(["add_to_cart", "remove_from_cart", "clear_cart"]);
const MAX_HISTORY = 60;

const busy = new Set<string>();

// ---------- MCP plumbing ----------

async function connectTools(userId: string): Promise<{ client: Client; specs: ToolSpec[]; close: () => Promise<void> }> {
  const server = buildMcpServer(userId);
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "genie", version: "1.0.0" });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  const specs: ToolSpec[] = tools
    .filter((t) => !RUNTIME_ONLY.has(t.name))
    .map((t) => ({ type: "function", function: { name: t.name, description: t.description ?? "", parameters: simplifySchema(t.inputSchema) } }));
  return {
    client,
    specs,
    close: async () => {
      await client.close().catch(() => {});
      await server.close().catch(() => {});
    },
  };
}

/** Keeps the JSON Schema subset every provider accepts (Gemini rejects $schema, exclusiveMinimum, ...). */
export function simplifySchema(schema: any): Record<string, unknown> {
  if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
  const out: Record<string, unknown> = {};
  if (schema.type) out.type = schema.type;
  if (schema.description) out.description = schema.description;
  if (Array.isArray(schema.enum)) out.enum = schema.enum;
  if (schema.items) out.items = simplifySchema(schema.items);
  if (schema.properties) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, simplifySchema(v)]));
    if (Array.isArray(schema.required) && schema.required.length) out.required = schema.required;
  }
  if (out.type === "object" && !out.properties) out.properties = {};
  return out;
}

async function callTool(client: Client, name: string, args: Record<string, unknown>): Promise<{ ok: boolean; data: any; text: string; ms: number }> {
  const t0 = Date.now();
  try {
    const res: any = await client.callTool({ name, arguments: args });
    const text = (res.content ?? []).map((c: any) => (c.type === "text" ? c.text : "")).join("") || "{}";
    let data: any = res.structuredContent;
    if (!data) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { error: { code: "TOOL_ERROR", message: text } };
      }
    }
    return { ok: !res.isError, data, text, ms: Date.now() - t0 };
  } catch (e: any) {
    const data = { error: { code: "TOOL_ERROR", message: String(e?.message ?? e).slice(0, 300) } };
    return { ok: false, data, text: JSON.stringify(data), ms: Date.now() - t0 };
  }
}

// ---------- conversation storage ----------

async function loadConversation(user: User, id: string | null | undefined): Promise<{ id: string; messages: ChatMessage[]; state: ConversationState }> {
  const db = await getDb();
  if (id) {
    const r = await db.query("SELECT id, messages, state FROM conversations WHERE id = $1 AND user_id = $2", [id, user.id]);
    if (r.rows[0]) return { id, messages: r.rows[0].messages ?? [], state: { ...freshState(), ...(r.rows[0].state ?? {}) } };
  }
  return { id: "cnv_" + crypto.randomBytes(9).toString("base64url"), messages: [], state: freshState() };
}

async function saveConversation(user: User, id: string, messages: ChatMessage[], state: ConversationState): Promise<void> {
  const db = await getDb();
  await db.query(
    `INSERT INTO conversations (id, user_id, messages, state, updated_at) VALUES ($1, $2, $3::jsonb, $4::jsonb, now())
     ON CONFLICT (id) DO UPDATE SET messages = $3::jsonb, state = $4::jsonb, updated_at = now()`,
    [id, user.id, j(trimHistory(messages)), j(state)],
  );
}

/** Keeps the last MAX_HISTORY messages, cut at a user turn so tool calls stay paired with their results. */
export function trimHistory(messages: ChatMessage[]): ChatMessage[] {
  if (messages.length <= MAX_HISTORY) return messages;
  let start = messages.length - MAX_HISTORY;
  while (start < messages.length && messages[start].role !== "user") start++;
  return messages.slice(start);
}

/** Old tool results are bulky and stale; the model only needs the recent ones verbatim. */
function forModel(messages: ChatMessage[]): ChatMessage[] {
  const userIdx = messages.map((m, i) => (m.role === "user" ? i : -1)).filter((i) => i >= 0);
  const cutoff = userIdx.length > 2 ? userIdx[userIdx.length - 2] : 0;
  return messages.map((m, i) => (m.role === "tool" && i < cutoff && (m.content?.length ?? 0) > 600 ? { ...m, content: m.content!.slice(0, 600) + '…"[older tool result trimmed]' } : m));
}

// ---------- the turn ----------

const rupees = (n: number) => "₹" + n.toLocaleString("en-IN");

export async function runTurn(userId: string, input: { message: string; conversation_id?: string | null }, emit: (e: GenieEvent) => void, signal?: AbortSignal): Promise<TurnStats> {
  const started = Date.now();
  const text = (input.message ?? "").trim();
  if (!text) throw new AppError("VALIDATION_ERROR", "message is required", 400);
  if (text.length > 2000) throw new AppError("VALIDATION_ERROR", "message is too long (2000 characters max)", 400);

  const user = await getUser(userId);
  const convo = await loadConversation(user, input.conversation_id);
  if (busy.has(convo.id)) throw new AppError("BUSY", "Genie is still answering the previous message in this conversation", 409);
  busy.add(convo.id);

  const stats: TurnStats = { conversation_id: convo.id, tool_calls: 0, llm_calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0, awaiting_confirmation: false, order_id: null };
  const { messages, state } = convo;
  const tools = await connectTools(user.id);
  emit({ type: "conversation", conversation_id: convo.id });

  const say = (t: string) => {
    emit({ type: "text", delta: t });
    messages.push({ role: "assistant", content: t });
  };

  /** Runs one tool through MCP, emits trace events and returns the result. */
  const exec = async (call: ToolCall, by: "model" | "runtime") => {
    let args: Record<string, unknown> = {};
    try {
      args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
    } catch {
      const data = { error: { code: "BAD_ARGUMENTS", message: "Tool arguments were not valid JSON" } };
      emit({ type: "tool_call", id: call.id, name: call.function.name, args: call.function.arguments, by });
      emit({ type: "tool_result", id: call.id, name: call.function.name, ok: false, ms: 0, result: data });
      return { ok: false, data, text: JSON.stringify(data), ms: 0 };
    }
    if (call.function.name === "preview_order" && state.max_total != null) {
      // The remembered limit always applies; a model can only tighten it, never drop it.
      const asked = typeof args.max_total === "number" ? args.max_total : Infinity;
      args = { ...args, max_total: Math.min(asked, state.max_total) };
    }
    emit({ type: "tool_call", id: call.id, name: call.function.name, args, by });
    stats.tool_calls++;
    const res = await callTool(tools.client, call.function.name, args);
    emit({ type: "tool_result", id: call.id, name: call.function.name, ok: res.ok, ms: res.ms, result: res.data });
    return res;
  };

  try {
    messages.push({ role: "user", content: text });

    // A preview is only "waiting" for the single turn right after it was shown.
    const pending = state.pending;
    state.pending = null;
    let runModel = true;

    // Spending limit: only the user's own words change it. A newly stated figure replaces the old
    // one and "go over the limit" / "no limit" drops it. A bare "yes" never does: it answers
    // whatever the model last asked, which may have been "shall I find something cheaper?".
    const limit = parseSpendLimit(text);
    if (limit?.kind === "set") state.max_total = limit.amount;
    else if (limit?.kind === "clear") state.max_total = null;

    if (pending && isAffirmative(text)) {
      const call: ToolCall = {
        id: "call_rt_" + crypto.randomBytes(4).toString("hex"),
        type: "function",
        function: { name: "place_order", arguments: JSON.stringify({ confirmation_id: pending.confirmation_id, ...(pending.stage === "second" ? { reconfirmed_total: pending.total } : {}) }) },
      };
      const res = await exec(call, "runtime");
      messages.push({ role: "assistant", content: null, tool_calls: [call] }, { role: "tool", tool_call_id: call.id, content: res.text });
      if (res.ok) {
        const o = res.data.order;
        stats.order_id = o.order_id;
        state.max_total = null; // the limit was for this order; the next one starts fresh
        emit({ type: "order", order: o });
        emit({ type: "cart", cart: await getCart(user) });
        say(`Order placed with ${o.restaurant.name}. Total ${rupees(o.total)}, arriving in about ${o.eta_min} minutes. Order id: ${o.order_id}. I'll keep the live status here.`);
        runModel = false;
      } else if (res.data?.error?.code === "RECONFIRMATION_REQUIRED" && pending.stage === "first") {
        // The "ask again" for big or over-budget orders is written by code, not left to the model.
        const reasons: string[] = res.data.error.details?.reasons ?? [];
        const why = [reasons.includes("HIGH_VALUE") ? `above ${rupees(config.highValueThreshold)}` : "", reasons.includes("OVER_PROFILE_BUDGET") && user.budget != null ? `above your ${rupees(user.budget)} budget` : ""].filter(Boolean).join(" and ");
        state.pending = { ...pending, stage: "second" };
        say(`Just to be sure: this order comes to ${rupees(pending.total)}, which is ${why || "a large amount"}. Nothing is placed yet. Reply "yes" once more to place it, or tell me what to change.`);
        runModel = false;
      }
      // Any other failure (expired, cart changed, restaurant closed) goes to the model to recover.
    }

    if (runModel) {
      if (!llmConfigured()) {
        say("Genie's language model is not configured on this server (set LLM_API_KEY and LLM_MODEL). The MCP tools at /mcp still work from any assistant.");
      } else {
        const limitNote =
          state.max_total != null
            ? `\n\nSpending limit for this order: the user asked to stay within ${rupees(state.max_total)} in total. The app adds it to every preview_order for you. Search with prices that fit. If preview_order is refused with OVER_STATED_LIMIT, tell the user the total and offer something cheaper. Only the user can change the limit, by giving a new amount or saying to go over it; you cannot, so do not ask a yes/no question about going over it.`
            : "";
        const system: ChatMessage = { role: "system", content: buildSystemPrompt(user, await usuals(user)) + limitNote };
        let finalText = "";
        for (let step = 0; step < config.llm.maxSteps; step++) {
          const res = await chatStream({ messages: [system, ...forModel(messages)], tools: tools.specs, onText: (d) => emit({ type: "text", delta: d }), signal });
          stats.llm_calls++;
          stats.input_tokens += res.usage.input;
          stats.output_tokens += res.usage.output;
          messages.push({ role: "assistant", content: res.content || null, ...(res.toolCalls.length ? { tool_calls: res.toolCalls } : {}) });
          finalText = res.content;
          if (!res.toolCalls.length) break;
          if (res.content) emit({ type: "text", delta: "\n" });

          for (const call of res.toolCalls) {
            const name = call.function.name;
            if (RUNTIME_ONLY.has(name) || !tools.specs.some((s) => s.function.name === name)) {
              const data = { error: { code: "NOT_ALLOWED", message: name === "place_order" ? "You cannot place orders. Call preview_order, show it, and ask the user to confirm; the app places the order when they say yes." : `Unknown tool '${name}'` } };
              emit({ type: "tool_call", id: call.id, name, args: call.function.arguments, by: "model" });
              emit({ type: "tool_result", id: call.id, name, ok: false, ms: 0, result: data });
              messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(data) });
              continue;
            }
            const out = await exec(call, "model");
            messages.push({ role: "tool", tool_call_id: call.id, content: out.text });
            if (out.ok && CART_MUTATING.has(name)) {
              state.pending = null; // any cart change voids the preview
              emit({ type: "cart", cart: out.data.cart });
            }
            if (out.ok && name === "preview_order") {
              state.pending = { confirmation_id: out.data.confirmation_id, total: out.data.order_preview.total, requires_reconfirmation: out.data.requires_reconfirmation, stage: "first" };
              emit({ type: "preview", preview: out.data });
            }
          }
          if (step === config.llm.maxSteps - 1) {
            const t = "I've hit my step limit for this message. Tell me how you'd like to continue.";
            say(finalText ? "\n" + t : t);
          }
        }
      }
    }

    stats.awaiting_confirmation = state.pending !== null;
  } catch (e: any) {
    const msg = e instanceof AppError ? e.message : `Genie ran into a problem: ${String(e?.message ?? e).slice(0, 200)}`;
    // Keep the transcript valid for the next turn: drop a trailing assistant message whose tool calls never got results.
    const last = messages[messages.length - 1];
    if (last?.role === "assistant" && last.tool_calls?.length) messages.pop();
    messages.push({ role: "assistant", content: msg });
    emit({ type: "error", message: msg });
  } finally {
    stats.cost_usd = costUsd({ input: stats.input_tokens, output: stats.output_tokens });
    stats.latency_ms = Date.now() - started;
    await saveConversation(user, convo.id, messages, state).catch((e) => console.error("[genie] save failed", e));
    await tools.close();
    busy.delete(convo.id);
  }
  emit({ type: "done", stats });
  return stats;
}

/** Transcript for the web app: user and assistant text only. */
export async function getConversation(userId: string, id: string) {
  const db = await getDb();
  const r = await db.query("SELECT id, messages, state FROM conversations WHERE id = $1 AND user_id = $2", [id, userId]);
  if (!r.rows[0]) throw new AppError("NOT_FOUND", "Conversation not found", 404);
  const msgs = (r.rows[0].messages as ChatMessage[]).filter((m) => (m.role === "user" || m.role === "assistant") && m.content).map((m) => ({ role: m.role, content: m.content }));
  return { conversation_id: id, messages: msgs, awaiting_confirmation: Boolean(r.rows[0].state?.pending) };
}
