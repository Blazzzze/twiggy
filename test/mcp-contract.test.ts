import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, evalToken, mcp, startTestServer, stopTestServer, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeAll(async () => {
  ctx = await startTestServer();
});
afterAll(() => stopTestServer(ctx));

const REQUIRED = ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"];

describe("required contract", () => {
  it("POST /api/eval/token returns exactly {token} for a fresh user", async () => {
    const r = await api(ctx, "POST", "/api/eval/token", { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    expect(r.status).toBe(200);
    expect(Object.keys(r.json)).toEqual(["token"]);
    const r2 = await api(ctx, "POST", "/api/eval/token", { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    expect(r2.json.token).not.toBe(r.json.token);
    const me = await api(ctx, "GET", "/api/me", undefined, r.json.token);
    expect(me.json.user).toMatchObject({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
  });

  it("accepts every diet in the contract and rejects unknown ones", async () => {
    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) expect((await api(ctx, "POST", "/api/eval/token", { diet, allergens: [], city: "Pune", budget: 500 })).status).toBe(200);
    expect((await api(ctx, "POST", "/api/eval/token", { diet: "carnivore", allergens: [], city: "Pune" })).status).toBe(400);
    // Profile without a budget (as in the sample intents) is fine.
    expect((await api(ctx, "POST", "/api/eval/token", { diet: "jain", allergens: ["gluten"], city: "Delhi" })).status).toBe(200);
  });

  it("/mcp rejects missing and wrong bearer tokens", async () => {
    const body = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    const none = await fetch(ctx.base + "/mcp", { method: "POST", headers, body: JSON.stringify(body) });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toContain("Bearer");
    const bad = await fetch(ctx.base + "/mcp", { method: "POST", headers: { ...headers, Authorization: "Bearer twg_not_a_real_token_000000000000" }, body: JSON.stringify(body) });
    expect(bad.status).toBe(401);
  });

  it("lists the 8 required tools with typed input and output schemas", async () => {
    const m = await mcp(ctx, await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 }));
    const { tools } = await m.client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of REQUIRED) expect(names).toContain(n);
    for (const t of tools) {
      expect(t.description && t.description.length).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
    const place = tools.find((t) => t.name === "place_order")!;
    expect(place.inputSchema.required).toContain("confirmation_id");
    await m.close();
  });

  it("runs the README example ids end to end: get_menu R001, add_to_cart D0001, preview, place, track, cancel", async () => {
    const m = await mcp(ctx, await evalToken(ctx, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }));
    const menu = await m.call("get_menu", { restaurant_id: "R001" });
    expect(menu.ok).toBe(true);
    expect(menu.data.restaurant.restaurant_id).toBe("R001");
    expect(menu.data.items).toHaveLength(25);
    expect(menu.data.items.map((i: any) => i.dish_id)).toContain("D0001");

    const add = await m.call("add_to_cart", { dish_id: "D0001" });
    expect(add.ok).toBe(true);
    expect(add.data.cart.items).toEqual([expect.objectContaining({ dish_id: "D0001", quantity: 1, unit_price: 343 })]);
    expect(add.data.cart.total).toBe(343);

    const cart = await m.call("view_cart");
    expect(cart.data.cart.item_count).toBe(1);

    const preview = await m.call("preview_order");
    expect(preview.ok).toBe(true);
    expect(preview.data.confirmation_id).toMatch(/^cnf_/);
    expect(preview.data.requires_reconfirmation).toBe(false);

    const placed = await m.call("place_order", { confirmation_id: preview.data.confirmation_id });
    expect(placed.ok).toBe(true);
    expect(placed.data.order.status).toBe("PLACED");
    expect(placed.data.order.total).toBe(343);

    const tracked = await m.call("track_order", { order_id: placed.data.order.order_id });
    expect(tracked.ok).toBe(true);
    expect(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]).toContain(tracked.data.order.status);

    expect((await m.call("view_cart")).data.cart.items).toHaveLength(0);

    const m2 = await mcp(ctx, await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 }));
    await m2.call("add_to_cart", { dish_id: "D0002", quantity: 2 });
    const p2 = await m2.call("preview_order");
    const o2 = await m2.call("place_order", { confirmation_id: p2.data.confirmation_id });
    const cancelled = await m2.call("cancel_order", { order_id: o2.data.order.order_id });
    expect(cancelled.ok).toBe(true);
    expect(cancelled.data.order.status).toBe("CANCELLED");
    await m.close();
    await m2.close();
  });

  it("works for a user whose city differs from the restaurant's (ids from the README must always resolve)", async () => {
    const m = await mcp(ctx, await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Mumbai", budget: 500 }));
    expect((await m.call("get_menu", { restaurant_id: "R001" })).ok).toBe(true);
    const add = await m.call("add_to_cart", { dish_id: "D0001" });
    expect(add.ok).toBe(true);
    expect(add.data.cart.warnings.join(" ")).toContain("FAR_AWAY");
    await m.close();
  });
});
