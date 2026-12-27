import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getCatalog } from "../src/catalog.js";
import { config } from "../src/config.js";
import { CITY_CENTRES, haversineKm, normalizeCity } from "../src/geo.js";
import { startSimulator, stopSimulator } from "../src/services/orders.js";
import { api, evalToken, sleep, startTestServer, stopTestServer, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeAll(async () => {
  ctx = await startTestServer();
  startSimulator();
});
afterAll(async () => {
  stopSimulator();
  await stopTestServer(ctx);
});

describe("auth and profile", () => {
  it("signs up, logs in, updates the profile and logs out", async () => {
    const email = `a-${Date.now()}@example.com`;
    const bad = await api(ctx, "POST", "/api/auth/signup", { email, password: "short" });
    expect(bad.status).toBe(400);
    const s = await api(ctx, "POST", "/api/auth/signup", { email, password: "correct horse battery", name: "Asha", diet: "Jain", allergens: ["Peanuts", "milk"], city: "bangalore", address: "12 MG Road" });
    expect(s.status).toBe(201);
    expect(s.json.user).toMatchObject({ diet: "jain", allergens: ["dairy", "peanut"], city: "Bengaluru", budget: 500, address: "12 MG Road" });
    expect(JSON.stringify(s.json)).not.toMatch(/password/);

    expect((await api(ctx, "POST", "/api/auth/signup", { email, password: "another password" })).status).toBe(409);
    expect((await api(ctx, "POST", "/api/auth/login", { email, password: "wrong password!" })).status).toBe(401);
    expect((await api(ctx, "POST", "/api/auth/login", { email: "nobody@example.com", password: "wrong password!" })).status).toBe(401);
    const l = await api(ctx, "POST", "/api/auth/login", { email, password: "correct horse battery" });
    expect(l.status).toBe(200);

    const u = await api(ctx, "PUT", "/api/me", { diet: "veg", budget: 800, allergens: [] }, l.json.token);
    expect(u.json.user).toMatchObject({ diet: "veg", budget: 800, allergens: [] });
    expect((await api(ctx, "PUT", "/api/me", { diet: "fruitarian" }, l.json.token)).status).toBe(400);

    expect((await api(ctx, "POST", "/api/auth/logout", {}, l.json.token)).status).toBe(200);
    expect((await api(ctx, "GET", "/api/me", undefined, l.json.token)).status).toBe(401);
    // The signup token is a different session and still works.
    expect((await api(ctx, "GET", "/api/me", undefined, s.json.token)).status).toBe(200);
  });

  it("every commerce endpoint needs a token", async () => {
    for (const [m, p] of [["GET", "/api/restaurants"], ["GET", "/api/cart"], ["POST", "/api/orders/preview"], ["GET", "/api/orders"], ["POST", "/api/chat"]] as const)
      expect((await api(ctx, m, p, m === "POST" ? {} : undefined)).status).toBe(401);
  });

  it("maps city spellings", () => {
    expect(normalizeCity("bangalore")).toBe("Bengaluru");
    expect(normalizeCity(" New Delhi ")).toBe("Delhi");
    expect(normalizeCity("Bombay")).toBe("Mumbai");
  });
});

describe("search", () => {
  it("ETA = prep time + distance-based travel time", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru" });
    const menu = await api(ctx, "GET", "/api/restaurants/R001/menu", undefined, token);
    const r = getCatalog().restaurants.get("R001")!;
    const km = haversineKm(CITY_CENTRES.Bengaluru, r);
    const travel = Math.ceil(km * config.travelMinPerKm);
    expect(menu.json.restaurant.travel_min).toBe(travel);
    for (const item of menu.json.items) expect(item.eta_min).toBe(item.prep_minutes + travel);
  });

  it("applies cuisine, veg, price, rating, spice and ETA filters together", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Pune" });
    const q = "/api/restaurants?cuisine=North%20Indian&veg_only=true&max_price=300&min_rating=4&min_spice=2&max_spice=3&max_eta_min=45&limit=20&dishes_per_restaurant=10";
    const res = await api(ctx, "GET", q, undefined, token);
    expect(res.status).toBe(200);
    expect(res.json.restaurants.length).toBeGreaterThan(0);
    for (const r of res.json.restaurants) {
      expect(r.cuisine).toBe("North Indian");
      expect(r.city).toBe("Pune");
      expect(r.rating).toBeGreaterThanOrEqual(4);
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.spice_level).toBeGreaterThanOrEqual(2);
        expect(d.spice_level).toBeLessThanOrEqual(3);
        expect(d.eta_min).toBeLessThanOrEqual(45);
      }
    }
  });

  it("finds dishes by name with typos and plurals, and restaurants by name", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Mumbai" });
    const a = await api(ctx, "GET", "/api/restaurants?query=chicken%20biriyanis", undefined, token);
    expect(a.json.restaurants.length).toBeGreaterThan(0);
    for (const r of a.json.restaurants) for (const d of r.matching_dishes) expect(d.name).toMatch(/Chicken Biryani/);
    const b = await api(ctx, "GET", "/api/restaurants?query=Dosa%20Express%202", undefined, token);
    expect(b.json.restaurants[0].restaurant_id).toBe("R002");
  });

  it("sorts by ETA and by price", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Delhi" });
    const eta = (await api(ctx, "GET", "/api/restaurants?sort_by=eta&limit=20", undefined, token)).json.restaurants.map((r: any) => r.eta_min);
    expect(eta).toEqual([...eta].sort((x, y) => x - y));
    const cheap = (await api(ctx, "GET", "/api/restaurants?sort_by=price&limit=20&dishes_per_restaurant=1", undefined, token)).json.restaurants.map((r: any) => r.matching_dishes[0].price);
    expect(cheap).toEqual([...cheap].sort((x, y) => x - y));
  });
});

describe("cart", () => {
  it("adds, sets quantity, enforces one restaurant per cart, removes and clears", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    const add = (body: unknown) => api(ctx, "POST", "/api/cart/items", body, token);
    expect((await add({ dish_id: "D0001" })).json.cart.total).toBe(343);
    expect((await add({ dish_id: "D0001", quantity: 2 })).json.cart.items[0].quantity).toBe(3);
    expect((await add({ dish_id: "D0001", quantity: 2, mode: "set" })).json.cart.total).toBe(686);
    expect((await add({ dish_id: "D0002" })).json.cart.items).toHaveLength(2);

    const other = [...getCatalog().dishes.values()].find((d) => d.restaurantId !== "R001" && getCatalog().restaurants.get(d.restaurantId)!.city === "Bengaluru" && getCatalog().restaurants.get(d.restaurantId)!.isOpen)!;
    const conflict = await add({ dish_id: other.id });
    expect(conflict.status).toBe(409);
    expect(conflict.json.error.code).toBe("CART_RESTAURANT_CONFLICT");
    const replaced = await add({ dish_id: other.id, replace_cart: true });
    expect(replaced.json.cart.items.map((i: any) => i.dish_id)).toEqual([other.id]);

    expect((await add({ dish_id: other.id, quantity: 21, mode: "set" })).json.error.code).toBe("QUANTITY_LIMIT");
    expect((await add({ dish_id: "D9999" })).status).toBe(404);
    expect((await add({ dish_id: other.id, quantity: 0, mode: "set" })).json.cart.items).toHaveLength(0);
    await add({ dish_id: "D0001" });
    expect((await api(ctx, "DELETE", "/api/cart", undefined, token)).json.cart.items).toHaveLength(0);
    expect((await api(ctx, "POST", "/api/orders/preview", {}, token)).json.error.code).toBe("EMPTY_CART");
  });
});

describe("order lifecycle", () => {
  it("moves PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED, in that order, driven by the simulator", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    await api(ctx, "POST", "/api/cart/items", { dish_id: "D0001" }, token);
    const p = await api(ctx, "POST", "/api/orders/preview", {}, token);
    const placed = await api(ctx, "POST", "/api/orders", { confirmation_id: p.json.confirmation_id }, token);
    expect(placed.status).toBe(201);
    const id = placed.json.order.order_id;
    expect(placed.json.order.timeline.map((t: any) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);

    // Follow the live SSE stream (what the chat UI uses) and record every status it pushes.
    const res = await fetch(`${ctx.base}/api/orders/${id}/events`, { headers: { Authorization: `Bearer ${token}` } });
    const text = await res.text();
    const seen = [...text.matchAll(/"status":"([A-Z_]+)","restaurant"/g)].map((m) => m[1]);
    const order = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
    expect(seen[seen.length - 1]).toBe("DELIVERED");
    expect(seen.map((s) => order.indexOf(s))).toEqual([...seen.map((s) => order.indexOf(s))].sort((a, b) => a - b));
    expect(new Set(seen).size).toBeGreaterThanOrEqual(3);

    const done = await api(ctx, "GET", `/api/orders/${id}`, undefined, token);
    expect(done.json.order).toMatchObject({ status: "DELIVERED", can_cancel: false, minutes_remaining: 0 });
    const late = await api(ctx, "POST", `/api/orders/${id}/cancel`, {}, token);
    expect(late.status).toBe(409);
    expect(late.json.error.code).toBe("CANNOT_CANCEL");
  });

  it("can be cancelled early, and a cancelled order stays cancelled", async () => {
    const speed = config.simSecondsPerMinute;
    config.simSecondsPerMinute = 5; // slow the clock so the order is still PLACED
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    await api(ctx, "POST", "/api/cart/items", { dish_id: "D0001" }, token);
    const p = await api(ctx, "POST", "/api/orders/preview", {}, token);
    const placed = await api(ctx, "POST", "/api/orders", { confirmation_id: p.json.confirmation_id }, token);
    config.simSecondsPerMinute = speed;
    const id = placed.json.order.order_id;
    const c = await api(ctx, "POST", `/api/orders/${id}/cancel`, {}, token);
    expect(c.json.order.status).toBe("CANCELLED");
    await sleep(300);
    expect((await api(ctx, "GET", `/api/orders/${id}`, undefined, token)).json.order.status).toBe("CANCELLED");
    expect((await api(ctx, "POST", `/api/orders/${id}/cancel`, {}, token)).json.error.code).toBe("ALREADY_CANCELLED");
  });

  it("remembers what the user usually orders", async () => {
    const token = await evalToken(ctx, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
    for (let i = 0; i < 2; i++) {
      await api(ctx, "POST", "/api/cart/items", { dish_id: "D0001" }, token);
      const p = await api(ctx, "POST", "/api/orders/preview", {}, token);
      await api(ctx, "POST", "/api/orders", { confirmation_id: p.json.confirmation_id }, token);
    }
    const h = await api(ctx, "GET", "/api/orders", undefined, token);
    expect(h.json.orders).toHaveLength(2);
    expect(h.json.usuals.usual_dishes[0]).toMatchObject({ dish_id: "D0001", times_ordered: 2, can_order: true });
    expect(h.json.usuals.favourite_restaurants[0]).toMatchObject({ restaurant_id: "R001", orders: 2 });
  });
});
