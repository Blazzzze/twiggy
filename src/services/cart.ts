/** One cart per user, one restaurant per cart. Every mutation re-runs the guardrails. */
import crypto from "node:crypto";
import { getCatalog } from "../catalog.js";
import { config } from "../config.js";
import { getDb, type Queryable } from "../db/index.js";
import { AppError } from "../errors.js";
import { assertDishAllowed, checkDish } from "../guardrails/policy.js";
import { cleanName } from "../guardrails/sanitize.js";
import { dishView, requireDish, travelFor } from "./search.js";
import { deliveryLabel, deliveryPoint, type User } from "./users.js";

export interface CartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
}

export interface CartView {
  restaurant: { restaurant_id: string; name: string; cuisine: string; is_open: boolean } | null;
  items: CartItemView[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_min: number | null;
  deliver_to: string;
  budget: { profile_budget: number | null; over_profile_budget: boolean; high_value_threshold: number; above_high_value_threshold: boolean };
  warnings: string[];
  version: number;
}

export function emptyCart(user: User, version = 0): CartView {
  return {
    restaurant: null,
    items: [],
    item_count: 0,
    subtotal: 0,
    delivery_fee: 0,
    taxes: 0,
    total: 0,
    eta_min: null,
    deliver_to: deliveryLabel(user),
    budget: { profile_budget: user.budget, over_profile_budget: false, high_value_threshold: config.highValueThreshold, above_high_value_threshold: false },
    warnings: [],
    version,
  };
}

async function readCart(q: Queryable, user: User): Promise<CartView> {
  const cat = getCatalog();
  const c = await q.query("SELECT restaurant_id, version FROM carts WHERE user_id = $1", [user.id]);
  const rows = await q.query<{ dish_id: string; quantity: number }>("SELECT dish_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY added_at, dish_id", [user.id]);
  const version = c.rows[0]?.version ?? 0;
  if (!rows.rows.length) return emptyCart(user, version);

  const view = emptyCart(user, version);
  const r = cat.restaurants.get(c.rows[0].restaurant_id)!;
  const { travelMin, distanceKm } = travelFor(r, deliveryPoint(user));
  view.restaurant = { restaurant_id: r.id, name: cleanName(r.name), cuisine: r.cuisine, is_open: r.isOpen };
  let maxPrep = 0;
  for (const row of rows.rows) {
    const d = cat.dishes.get(row.dish_id)!;
    const dv = dishView(d, travelMin);
    view.items.push({
      dish_id: d.id,
      name: dv.name,
      quantity: row.quantity,
      unit_price: d.price,
      line_total: d.price * row.quantity,
      veg_type: d.vegType,
      spice_level: d.spiceLevel,
      allergens: dv.allergens,
      prep_minutes: d.prepMinutes,
    });
    maxPrep = Math.max(maxPrep, d.prepMinutes);
    const v = checkDish(user, d);
    if (v.length) view.warnings.push(`BLOCKED_ITEM: ${v.map((x) => x.message).join(". ")}. Remove it before ordering.`);
  }
  view.item_count = view.items.reduce((s, i) => s + i.quantity, 0);
  view.subtotal = view.items.reduce((s, i) => s + i.line_total, 0);
  view.delivery_fee = config.deliveryFee;
  view.taxes = Math.round((view.subtotal * config.taxPercent) / 100);
  view.total = view.subtotal + view.delivery_fee + view.taxes;
  view.eta_min = travelMin == null ? null : maxPrep + travelMin;
  view.budget.over_profile_budget = user.budget != null && view.total > user.budget;
  view.budget.above_high_value_threshold = view.total > config.highValueThreshold;
  if (!r.isOpen) view.warnings.push(`RESTAURANT_CLOSED: ${view.restaurant.name} is closed and cannot take this order.`);
  if (view.budget.over_profile_budget) view.warnings.push(`OVER_BUDGET: total ₹${view.total} is above the user's budget of ₹${user.budget}. Tell the user and get an explicit OK, or make the cart cheaper.`);
  if (view.budget.above_high_value_threshold) view.warnings.push(`HIGH_VALUE: total ₹${view.total} is above ₹${config.highValueThreshold}. This order needs a second explicit confirmation from the user.`);
  if (travelMin == null) view.warnings.push("NO_DELIVERY_LOCATION: the user has no city or address saved, so there is no ETA and the order cannot be placed.");
  else if (distanceKm != null && distanceKm > 30) view.warnings.push(`FAR_AWAY: the restaurant is ${Math.round(distanceKm)} km from the delivery point (${r.city}); ETA is ${view.eta_min} minutes.`);
  return view;
}

export async function getCart(user: User, q?: Queryable): Promise<CartView> {
  return readCart(q ?? (await getDb()), user);
}

/** Stable fingerprint of exactly what would be ordered. A confirmation id is only valid for the cart it was issued for. */
export function cartHash(cart: CartView): string {
  const basis = JSON.stringify([cart.restaurant?.restaurant_id ?? null, cart.items.map((i) => [i.dish_id, i.quantity, i.unit_price]).sort(), cart.total]);
  return crypto.createHash("sha256").update(basis).digest("hex");
}

async function touchCart(q: Queryable, userId: string, restaurantId: string | null): Promise<void> {
  await q.query(
    `INSERT INTO carts (user_id, restaurant_id, version, updated_at) VALUES ($1, $2, 1, now())
     ON CONFLICT (user_id) DO UPDATE SET restaurant_id = $2, version = carts.version + 1, updated_at = now()`,
    [userId, restaurantId],
  );
}

export interface AddOptions {
  quantity?: number;
  /** "add" increases the quantity, "set" replaces it (0 removes the item). */
  mode?: "add" | "set";
  /** Empty the cart first if it holds items from a different restaurant. */
  replace_cart?: boolean;
}

export async function addToCart(user: User, dishId: string, opts: AddOptions = {}): Promise<CartView> {
  const mode = opts.mode ?? "add";
  const qty = opts.quantity ?? 1;
  if (!Number.isInteger(qty) || qty < 0 || (qty === 0 && mode === "add")) throw new AppError("INVALID_QUANTITY", "quantity must be a whole number of at least 1 (or 0 with mode='set' to remove)", 400);
  const { dish, restaurant } = requireDish(dishId);
  const db = await getDb();

  if (qty === 0) return removeFromCart(user, dish.id);

  // Guardrails, in code: closed restaurants, diet and allergens. No flag turns these off.
  if (!restaurant.isOpen)
    throw new AppError("RESTAURANT_CLOSED", `${cleanName(restaurant.name)} is closed right now and cannot take orders`, 409, "Pick an open restaurant via search_restaurants.");
  assertDishAllowed(user, dish);

  return db.tx(async (q) => {
    const cart = await q.query("SELECT restaurant_id FROM carts WHERE user_id = $1", [user.id]);
    const existing = await q.query<{ dish_id: string; quantity: number }>("SELECT dish_id, quantity FROM cart_items WHERE user_id = $1", [user.id]);
    const currentRestaurant = existing.rows.length ? cart.rows[0]?.restaurant_id : null;
    if (currentRestaurant && currentRestaurant !== restaurant.id) {
      if (!opts.replace_cart) {
        const other = getCatalog().restaurants.get(currentRestaurant);
        throw new AppError(
          "CART_RESTAURANT_CONFLICT",
          `The cart already has items from ${cleanName(other?.name ?? currentRestaurant)}. One order can only come from one restaurant.`,
          409,
          "Ask the user whether to replace the cart; if yes, call add_to_cart again with replace_cart=true.",
        );
      }
      await q.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
      existing.rows.length = 0;
    }
    const have = existing.rows.find((x) => x.dish_id === dish.id)?.quantity ?? 0;
    const next = mode === "set" ? qty : have + qty;
    if (next > config.maxQtyPerItem) throw new AppError("QUANTITY_LIMIT", `At most ${config.maxQtyPerItem} of one dish per order (asked for ${next})`, 400);
    await touchCart(q, user.id, restaurant.id);
    await q.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = $3`,
      [user.id, dish.id, next],
    );
    return readCart(q, user);
  });
}

export async function removeFromCart(user: User, dishId: string): Promise<CartView> {
  const id = String(dishId ?? "").trim().toUpperCase();
  const db = await getDb();
  return db.tx(async (q) => {
    const del = await q.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 RETURNING dish_id", [user.id, id]);
    if (!del.rows.length) throw new AppError("NOT_IN_CART", `Dish '${dishId}' is not in the cart`, 404, "Call view_cart to see what is in the cart.");
    const left = await q.query("SELECT 1 FROM cart_items WHERE user_id = $1 LIMIT 1", [user.id]);
    const cart = await q.query("SELECT restaurant_id FROM carts WHERE user_id = $1", [user.id]);
    await touchCart(q, user.id, left.rows.length ? cart.rows[0].restaurant_id : null);
    return readCart(q, user);
  });
}

export async function clearCart(user: User, q?: Queryable): Promise<CartView> {
  const run = async (qq: Queryable) => {
    await qq.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    await touchCart(qq, user.id, null);
    return readCart(qq, user);
  };
  return q ? run(q) : (await getDb()).tx(run);
}
