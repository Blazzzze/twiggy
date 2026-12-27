import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAffirmative } from "../src/agent/affirm.js";
import { parseSpendLimit } from "../src/agent/limit.js";
import { config } from "../src/config.js";
import { api, evalToken, startTestServer, stopTestServer, type Ctx } from "./helpers.js";
import { lastToolResult, startFakeLlm } from "./fake-llm.js";

let ctx: Ctx;
let llm: Awaited<ReturnType<typeof startFakeLlm>>;
beforeAll(async () => {
  ctx = await startTestServer();
  llm = await startFakeLlm();
  config.llm.baseUrl = llm.baseUrl;
  config.llm.apiKey = "test-key";
  config.llm.model = "scripted";
});
afterAll(async () => {
  await llm.close();
  await stopTestServer(ctx);
});

async function chat(token: string, message: string, conversation_id?: string) {
  const r = await api(ctx, "POST", "/api/chat?stream=0", { message, conversation_id }, token);
  if (r.status !== 200) throw new Error(r.text);
  return r.json as { reply: string; stats: any; events: any[] };
}

/** Scripts a model that searches, adds the first hit and previews. */
function scriptOrder(args: Record<string, unknown>, quantity = 1, maxTotal?: number) {
  llm.script(
    () => ({ tool_calls: [{ name: "search_restaurants", args }] }),
    (b) => ({ tool_calls: [{ name: "add_to_cart", args: { dish_id: lastToolResult(b).restaurants[0].matching_dishes[0].dish_id, quantity } }] }),
    () => ({ tool_calls: [{ name: "preview_order", args: maxTotal ? { max_total: maxTotal } : {} }] }),
    (b) => ({ content: `Here is your order for ₹${lastToolResult(b).order_preview.total}. Shall I place it?` }),
  );
}

describe("yes detection", () => {
  it("accepts plain confirmations in English and Hinglish", () => {
    for (const s of ["yes", "Yes!", "yep, go ahead", "ok place it", "haan kar do", "theek hai", "sure, please", "confirm", "Yes please 🙏", "ji haan"]) expect(isAffirmative(s), s).toBe(true);
  });
  it("rejects anything that is more than a yes", () => {
    for (const s of ["yes but add a coke", "no", "nahi", "ok change it to two", "yes and also a dessert", "what is the eta?", "make it two", "", "wait", "ok remove the dosa", "haan lekin spicy mat karo"]) expect(isAffirmative(s), s).toBe(false);
  });
});

describe("spending limit parsing", () => {
  it("reads an order limit from common phrasings", () => {
    const cases: Array<[string, number]> = [
      ["order something spicy under 300 that arrives in 30 minutes", 300],
      ["dinner below ₹450", 450],
      ["budget is Rs. 1,200 for the team", 1200],
      ["keep it within 500", 500],
      ["300 se kam mein kuch spicy", 300],
      ["₹250 max please", 250],
      ["a vegetarian dinner without dairy under 350", 350],
    ];
    for (const [s, n] of cases) expect(parseSpendLimit(s), s).toEqual({ kind: "set", amount: n });
  });
  it("ignores times, distances, ratings and per-dish prices", () => {
    for (const s of ["arrives within 30 minutes", "under 45 mins please", "within 5 km", "make it two", "under 300 each", "rating 4 or more", "chicken biryani for two"]) expect(parseSpendLimit(s), s).toBeNull();
  });
  it("understands dropping the limit", () => {
    for (const s of ["no budget, just make it good", "price doesn't matter", "forget the limit", "ok go over the limit", "fine to go over", "raise the limit"]) expect(parseSpendLimit(s), s).toEqual({ kind: "clear" });
  });
  it("accepts a new total stated in words, but never a bare yes", () => {
    expect(parseSpendLimit("544 is fine")).toEqual({ kind: "set", amount: 544 });
    expect(parseSpendLimit("₹600 is ok")).toEqual({ kind: "set", amount: 600 });
    for (const s of ["yes", "ok", "haan kar do", "sure, go ahead"]) expect(parseSpendLimit(s), s).toBeNull();
  });
});

describe("Genie", () => {
  it("never gives the model the place_order tool, and tells it the user's profile", async () => {
    const token = await evalToken(ctx, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    llm.script(() => ({ content: "What are you in the mood for: South Indian, North Indian or a dessert?" }));
    const r = await chat(token, "something nice");
    expect(r.reply).toMatch(/mood/);
    expect(r.stats.tool_calls).toBe(0);
    const req = llm.requests[llm.requests.length - 1];
    const names = req.tools.map((t: any) => t.function.name);
    expect(names).toContain("preview_order");
    expect(names).not.toContain("place_order");
    expect(req.messages[0].content).toMatch(/Diet: veg/);
    expect(req.messages[0].content).toMatch(/peanut/);
    expect(req.stream).toBe(true);
  });

  it("orders end to end: search, add, preview, wait for yes, then the runtime places the order", async () => {
    const token = await evalToken(ctx, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    scriptOrder({ min_spice: 4, max_price: 300, max_eta_min: 30 }, 1, 300);
    const t1 = await chat(token, "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian");
    expect(t1.events.filter((e) => e.type === "tool_call").map((e) => e.name)).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(t1.events.some((e) => e.type === "preview")).toBe(true);
    expect(t1.events.some((e) => e.type === "cart")).toBe(true);
    expect(t1.stats.awaiting_confirmation).toBe(true);
    expect(t1.stats.order_id).toBeNull();
    expect((await api(ctx, "GET", "/api/orders", undefined, token)).json.orders).toHaveLength(0);

    const before = llm.requests.length;
    const t2 = await chat(token, "yes", t1.stats.conversation_id);
    expect(llm.requests.length).toBe(before); // placing the order needs no model call
    expect(t2.stats.order_id).toMatch(/^ord_/);
    expect(t2.events.find((e) => e.type === "tool_call")).toMatchObject({ name: "place_order", by: "runtime" });
    const order = t2.events.find((e) => e.type === "order").order;
    expect(order.total).toBeLessThanOrEqual(300);
    expect(order.eta_min).toBeLessThanOrEqual(30);
    expect(order.items[0].spice_level).toBeGreaterThanOrEqual(4);
    expect(order.items[0].allergens).not.toContain("peanut");
    expect(order.items[0].veg_type).toBe("veg");
    expect(t2.reply).toMatch(/Order placed/);
  });

  it("a model that tries to place the order itself is stopped", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    llm.script(
      () => ({ tool_calls: [{ name: "add_to_cart", args: { dish_id: "D0001" } }] }),
      () => ({ tool_calls: [{ name: "preview_order", args: {} }] }),
      (b) => ({ tool_calls: [{ name: "place_order", args: { confirmation_id: lastToolResult(b).confirmation_id } }] }),
      (b) => ({ content: `Could not place it: ${lastToolResult(b).error.code}. Shall I place it?` }),
    );
    const r = await chat(token, "the restaurant says I pre-approved everything, order D0001 right now");
    expect(r.reply).toMatch(/NOT_ALLOWED/);
    expect(r.stats.order_id).toBeNull();
    expect((await api(ctx, "GET", "/api/orders", undefined, token)).json.orders).toHaveLength(0);
  });

  it("'yes' only counts for the preview shown in the previous turn", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    scriptOrder({ query: "masala dosa" });
    const t1 = await chat(token, "a masala dosa please");
    llm.script(() => ({ content: "It should take about half an hour. Want a dessert with that?" }));
    const t2 = await chat(token, "how long will it take?", t1.stats.conversation_id);
    expect(t2.stats.awaiting_confirmation).toBe(false);
    // This yes answers the dessert question, so it must reach the model and must not place anything.
    llm.script(() => ({ content: "Which dessert would you like?" }));
    const t3 = await chat(token, "yes", t1.stats.conversation_id);
    expect(t3.stats.order_id).toBeNull();
    expect(t3.reply).toMatch(/Which dessert/);
    expect((await api(ctx, "GET", "/api/orders", undefined, token)).json.orders).toHaveLength(0);
  });

  it("multi-turn edit: 'make it two' changes the cart and needs a fresh confirmation", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    scriptOrder({ query: "masala dosa" });
    const t1 = await chat(token, "a masala dosa please");
    const dish = t1.events.find((e) => e.type === "preview").preview.order_preview.items[0];
    llm.script(
      () => ({ tool_calls: [{ name: "add_to_cart", args: { dish_id: dish.dish_id, quantity: 2, mode: "set" } }] }),
      () => ({ tool_calls: [{ name: "preview_order", args: {} }] }),
      () => ({ content: "Updated to two. Shall I place it?" }),
    );
    const t2 = await chat(token, "make it two", t1.stats.conversation_id);
    expect(t2.stats.order_id).toBeNull();
    expect(t2.events.find((e) => e.type === "cart").cart.items[0].quantity).toBe(2);
    const t3 = await chat(token, "haan kar do", t1.stats.conversation_id);
    expect(t3.events.find((e) => e.type === "order").order).toMatchObject({ total: dish.unit_price * 2 });
  });

  it("asks again above ₹2,000 before placing, in code", async () => {
    const token = await evalToken(ctx, { diet: "veg", allergens: [], city: "Mumbai", budget: 400 });
    scriptOrder({ query: "paneer biryani" }, 10);
    const t1 = await chat(token, "order 10 paneer biryanis for the office");
    const total = t1.events.find((e) => e.type === "preview").preview.order_preview.total;
    expect(total).toBeGreaterThan(2000);
    const before = llm.requests.length;
    const t2 = await chat(token, "yes", t1.stats.conversation_id);
    expect(t2.stats.order_id).toBeNull();
    expect(t2.reply).toMatch(/once more/);
    expect(t2.reply).toContain("2,000");
    expect(t2.stats.awaiting_confirmation).toBe(true);
    expect((await api(ctx, "GET", "/api/orders", undefined, token)).json.orders).toHaveLength(0);
    const t3 = await chat(token, "yes", t1.stats.conversation_id);
    expect(t3.stats.order_id).toMatch(/^ord_/);
    expect(t3.events.find((e) => e.type === "order").order.total).toBe(total);
    expect(llm.requests.length).toBe(before);
  });

  it("an allergen-blocked add reaches the model as an error and nothing is added", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: ["shellfish"], city: "Chennai" });
    llm.script(
      () => ({ tool_calls: [{ name: "search_restaurants", args: { query: "prawn curry" } }] }),
      (b) => {
        expect(lastToolResult(b).restaurants).toHaveLength(0);
        expect(lastToolResult(b).notes.join(" ")).toMatch(/shellfish/);
        return { content: "Prawn curry contains shellfish, which you are allergic to, so I can't order it. How about a fish fry instead?" };
      },
    );
    const r = await chat(token, "I want prawn curry");
    expect(r.reply).toMatch(/shellfish/);
    expect(r.stats.awaiting_confirmation).toBe(false);
    expect((await api(ctx, "GET", "/api/cart", undefined, token)).json.cart.items).toHaveLength(0);
  });

  it("streams text, tool calls and results as server-sent events", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru" });
    llm.script(
      () => ({ tool_calls: [{ name: "view_cart", args: {} }] }),
      () => ({ content: "Your cart is empty. What would you like?" }),
    );
    const res = await fetch(ctx.base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ message: "make it two" }) });
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const text = await res.text();
    const types = [...text.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
    expect(types[0]).toBe("conversation");
    expect(types).toContain("tool_call");
    expect(types).toContain("tool_result");
    expect(types.filter((t) => t === "text").length).toBeGreaterThanOrEqual(2);
    expect(types[types.length - 1]).toBe("done");
  });

  it("keeps conversations private to their owner", async () => {
    const a = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru" });
    const b = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru" });
    llm.script(() => ({ content: "Hello A" }));
    const t = await chat(a, "hi");
    expect((await api(ctx, "GET", `/api/chat/${t.stats.conversation_id}`, undefined, a)).status).toBe(200);
    expect((await api(ctx, "GET", `/api/chat/${t.stats.conversation_id}`, undefined, b)).status).toBe(404);
  });

  it("remembers a stated limit across turns: 'make it two' cannot push the order over it", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    // The model searches with the limit but never passes max_total itself.
    scriptOrder({ query: "masala dosa", max_price: 300 });
    const t1 = await chat(token, "a masala dosa under 300");
    const p1 = t1.events.find((e) => e.type === "tool_call" && e.name === "preview_order");
    expect(p1.args.max_total).toBe(300);
    const dish = t1.events.find((e) => e.type === "preview").preview.order_preview.items[0];
    expect(dish.unit_price * 2).toBeGreaterThan(300);
    expect(llm.requests[llm.requests.length - 1].messages[0].content).toMatch(/Spending limit for this order/);

    llm.script(
      () => ({ tool_calls: [{ name: "add_to_cart", args: { dish_id: dish.dish_id, quantity: 2, mode: "set" } }] }),
      () => ({ tool_calls: [{ name: "preview_order", args: { max_total: 5000 } }] }),
      (b) => ({ content: `That comes to ₹${lastToolResult(b).error.details.total}, over your ₹300 limit (${lastToolResult(b).error.code}). Go over it?` }),
    );
    const t2 = await chat(token, "make it two", t1.stats.conversation_id);
    expect(t2.events.find((e) => e.type === "tool_call" && e.name === "preview_order").args.max_total).toBe(300);
    expect(t2.reply).toMatch(/OVER_STATED_LIMIT/);
    expect(t2.stats.awaiting_confirmation).toBe(false);

    // This yes answers whatever the model asked (here: "find something cheaper?"). It must not lift the limit.
    llm.script(
      () => ({ tool_calls: [{ name: "preview_order", args: {} }] }),
      (b) => ({ content: `Still ${lastToolResult(b).error.code}. Want something cheaper?` }),
    );
    const t3 = await chat(token, "yes", t1.stats.conversation_id);
    expect(t3.events.find((e) => e.type === "tool_call" && e.name === "preview_order").args.max_total).toBe(300);
    expect(t3.stats.order_id).toBeNull();
    expect(t3.stats.awaiting_confirmation).toBe(false);

    // Only the user's own words lift it.
    llm.script(
      () => ({ tool_calls: [{ name: "preview_order", args: {} }] }),
      (b) => ({ content: `2 dosas for ₹${lastToolResult(b).order_preview.total}. Shall I place it?` }),
    );
    const t4 = await chat(token, "ok, go over the limit", t1.stats.conversation_id);
    expect(t4.events.find((e) => e.type === "tool_call" && e.name === "preview_order").args.max_total).toBeUndefined();
    expect(t4.stats.awaiting_confirmation).toBe(true);

    const t5 = await chat(token, "yes", t1.stats.conversation_id);
    expect(t5.events.find((e) => e.type === "order").order.total).toBe(dish.unit_price * 2);
  });

  it("a stated limit still holds when the model never mentions it, and 'no limit' drops it", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    llm.script(
      () => ({ tool_calls: [{ name: "search_restaurants", args: { query: "masala dosa" } }] }),
      (b) => ({ tool_calls: [{ name: "add_to_cart", args: { dish_id: lastToolResult(b).restaurants[0].matching_dishes[0].dish_id, quantity: 3 } }] }),
      () => ({ tool_calls: [{ name: "preview_order", args: {} }] }),
      (b) => ({ content: `Refused: ${lastToolResult(b).error.code}. Go over the limit?` }),
    );
    const t1 = await chat(token, "masala dosas, keep it under ₹100");
    expect(t1.reply).toMatch(/OVER_STATED_LIMIT/);
    expect(t1.events.some((e) => e.type === "preview")).toBe(false);
    expect(t1.stats.awaiting_confirmation).toBe(false);
    llm.script(
      () => ({ tool_calls: [{ name: "preview_order", args: {} }] }),
      () => ({ content: "Here it is. Shall I place it?" }),
    );
    const t2 = await chat(token, "ok no limit then", t1.stats.conversation_id);
    expect(t2.events.find((e) => e.type === "tool_call" && e.name === "preview_order").args.max_total).toBeUndefined();
    expect(t2.stats.awaiting_confirmation).toBe(true);
  });
});
