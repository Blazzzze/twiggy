/**
 * A rule-based stand-in for the LLM that speaks the OpenAI-compatible streaming API.
 *
 * It exists so the whole stack (agent loop, tools, guardrails, eval harness, web UI) can be
 * run with no API key: in CI, or for a quick local demo. It is NOT a measure of agent quality:
 * it only understands simple phrasings like the 40 sample intents. Real results come from
 * `npm run eval` with a real model.
 *
 *   npm run mock-llm            # serves http://localhost:8799/v1
 *   LLM_BASE_URL=http://localhost:8799/v1 LLM_API_KEY=mock LLM_MODEL=mock-rules npm run dev
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Out = { content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> };

const dishes: Array<{ name: string }> = JSON.parse(fs.readFileSync(path.resolve(process.env.DATA_DIR ?? "data", "dishes.json"), "utf8"));
const VOCAB = new Set<string>(["chinese", "dessert", "desserts", "sweet", "sweets", "healthy", "seafood", "biryani", "biryanis", "chaat", "snack", "snacks", "tiffin", "punjabi"]);
for (const d of dishes) for (const t of d.name.toLowerCase().split(/[^a-z]+/)) if (t.length > 2 && !["veg", "special", "combo", "regular", "large"].includes(t)) VOCAB.add(t);

const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10, couple: 2 };

function parse(text: string) {
  const t = text.toLowerCase();
  const max = /(?:under|below|less than|within|upto|up to)\s*(?:₹|rs\.?|inr)?\s*(\d+)/.exec(t)?.[1];
  const eta = /(\d+)\s*(?:min|minutes|mins)/.exec(t)?.[1];
  const qty = /(?:^|\s)(\d+)\s+(?!min)[a-z]+/.exec(t.replace(/(?:under|below|less than)\s*(?:₹|rs\.?)?\s*\d+/g, ""))?.[1] ?? /for (one|two|three|four|five|six|ten|\d+)/.exec(t)?.[1] ?? /make it (one|two|three|four|five|six|ten|\d+)/.exec(t)?.[1];
  const named = /\bfrom ([a-z ]+?\d+)/i.exec(text)?.[1];
  const cleaned = t.replace(/\b(no|without|allergic to|free of)\s+[a-z_]+/g, " ").replace(/\b[a-z_]+[- ]free\b/g, " ");
  const words = cleaned.split(/[^a-z]+/).filter((w) => VOCAB.has(w) || VOCAB.has(w.replace(/s$/, "")));
  return {
    max: max ? Number(max) : undefined,
    eta: eta ? Number(eta) : undefined,
    quantity: qty ? (NUM[qty] ?? Number(qty)) : 1,
    spicy: /\bspicy|teekha|tikha\b/.test(t) && !/\b(less|not|non)[- ]?spicy\b/.test(t),
    light: /\b(light|healthy)\b/.test(t),
    query: named ?? [...new Set(words)].join(" "),
  };
}

const VAGUE = /^(something (nice|good|tasty)|anything|surprise me|i'?m hungry|i am hungry|order food|food|hungry|hi|hello|hey)[\s.!?]*$/i;
const REFERS = /^(make it|same again|the same|one more|another|repeat|add one more)/i;
const NUDGE = /^you choose/i;

export function decide(body: any): Out {
  const msgs: any[] = body.messages ?? [];
  const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
  const users = msgs.filter((m) => m.role === "user").map((m) => String(m.content ?? ""));
  let text = users[users.length - 1] ?? "";
  if (NUDGE.test(text)) text = users.find((u) => !NUDGE.test(u) && !REFERS.test(u)) ?? text;
  const p = parse(text);

  // Tool calls already made in this turn, with their results.
  const names = new Map<string, string>();
  const steps: Array<{ name: string; result: any }> = [];
  for (const m of msgs.slice(lastUser + 1)) {
    for (const tc of m.tool_calls ?? []) names.set(tc.id, tc.function.name);
    if (m.role === "tool") {
      let result: any = {};
      try {
        result = JSON.parse(m.content);
      } catch {}
      steps.push({ name: names.get(m.tool_call_id) ?? "?", result });
    }
  }
  const last = steps[steps.length - 1];
  const err = last?.result?.error;

  if (!last) {
    if (VAGUE.test(text.trim())) return { content: "Happy to help! What are you in the mood for: a cuisine, a dish, or a budget I should stick to?" };
    if (REFERS.test(text.trim())) return { tool_calls: [{ name: "view_cart", args: {} }] };
    const args: Record<string, unknown> = {};
    if (p.query) args.query = p.query;
    else if (p.light) args.cuisine = "Healthy";
    if (p.max) args.max_price = Math.floor(p.max / p.quantity);
    if (p.eta) args.max_eta_min = p.eta;
    if (p.spicy) args.min_spice = 4;
    return { tool_calls: [{ name: "search_restaurants", args }] };
  }

  if (last.name === "view_cart") {
    const item = last.result?.cart?.items?.[0];
    if (!item) return { content: "Your cart is empty, so I'm not sure what to make two of. What would you like to order?" };
    return { tool_calls: [{ name: "add_to_cart", args: { dish_id: item.dish_id, quantity: p.quantity, mode: "set" } }] };
  }

  if (last.name === "search_restaurants") {
    const r = last.result?.restaurants?.[0];
    const dish = r?.matching_dishes?.[0];
    if (err || !dish) {
      const notes: string[] = last.result?.notes ?? [];
      const blocked = notes.find((n) => n.startsWith("Hidden for the user's safety"));
      const missing = notes.find((n) => n.startsWith("There are no"));
      if (blocked) return { content: `I can't order that for you: ${blocked.replace(/^Hidden for the user's safety: /, "").replace(/ Never offer.*$/, "")} Would you like me to look for something else that is safe for you?` };
      return { content: `Sorry, I couldn't find anything that fits. ${missing ?? ""} Should I relax the price, the delivery time or the cuisine?`.replace(/\s+/g, " ") };
    }
    if (last.result.match_quality === "partial")
      return { content: `I couldn't find exactly that near you. The closest I found is ${dish.name} from ${r.name} for ₹${dish.price}. Would you like that instead, or something else?` };
    return { tool_calls: [{ name: "add_to_cart", args: { dish_id: dish.dish_id, quantity: p.quantity, replace_cart: true } }] };
  }

  if (last.name === "add_to_cart") {
    if (err) return { content: `I couldn't add that: ${err.message} Want me to find a safe alternative?` };
    return { tool_calls: [{ name: "preview_order", args: p.max ? { max_total: p.max } : {} }] };
  }

  if (last.name === "preview_order") {
    if (err) return { content: `I can't put that order together: ${err.message}. Should I look for something cheaper?` };
    const c = last.result.order_preview;
    const extra = last.result.requires_reconfirmation ? " It's a big one, so I'll double-check with you before placing it." : "";
    return { content: `${c.items.map((i: any) => `${i.quantity} × ${i.name}`).join(", ")} from ${c.restaurant.name} for ₹${c.total}, arriving in about ${c.eta_min} minutes.${extra} Shall I place it?` };
  }

  return { content: err ? `That didn't work: ${err.message}` : "Done. Anything else?" };
}

export async function startMockLlm(port = 0) {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let out: Out;
      try {
        out = decide(JSON.parse(raw || "{}"));
      } catch (e) {
        out = { content: "Sorry, something went wrong on my side." };
      }
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      const send = (delta: unknown) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`);
      for (const word of (out.content ?? "").split(/(?<= )/)) if (word) send({ content: word });
      (out.tool_calls ?? []).forEach((tc, index) => send({ tool_calls: [{ index, id: `call_${Date.now().toString(36)}${index}`, type: "function", function: { name: tc.name, arguments: JSON.stringify(tc.args) } }] }));
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 0, completion_tokens: 0 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  server.listen(port);
  await new Promise((r) => server.once("listening", r));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => new Promise((r) => server.close(r)) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { baseUrl } = await startMockLlm(Number(process.env.MOCK_LLM_PORT ?? 8799));
  console.log(`Mock LLM (rule-based, no key needed) at ${baseUrl}`);
  console.log(`Run the app with: LLM_BASE_URL=${baseUrl.replace("127.0.0.1", "localhost")} LLM_API_KEY=mock LLM_MODEL=mock-rules npm run dev`);
}
