/**
 * Checkout and the order lifecycle.
 *
 *   preview_order  -> freezes the cart into a short-lived, single-use confirmation id
 *   place_order    -> only succeeds with that id, for the same user and the same unchanged cart
 *
 * Orders then move PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED on a
 * timeline fixed at placement. The simulator persists each transition; reads derive the
 * status from the same timeline, so the answer is right even between ticks.
 */
import crypto from "node:crypto";
import { getCatalog } from "../catalog.js";
import { config } from "../config.js";
import { getDb, j, type Queryable } from "../db/index.js";
import { AppError, notFound } from "../errors.js";
import { checkDish } from "../guardrails/policy.js";
import { cleanName } from "../guardrails/sanitize.js";
import { cartHash, clearCart, getCart, type CartView } from "./cart.js";
import { travelFor } from "./search.js";
import { deliveryLabel, deliveryPoint, type User } from "./users.js";

export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof LIFECYCLE)[number] | "CANCELLED";
const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

type Reason = "HIGH_VALUE" | "OVER_PROFILE_BUDGET";

/** Things that make a cart impossible to order, whatever the model or user says. */
function assertOrderable(user: User, cart: CartView): void {
  if (!cart.items.length || !cart.restaurant) throw new AppError("EMPTY_CART", "The cart is empty", 409, "Add a dish with add_to_cart first.");
  const cat = getCatalog();
  const r = cat.restaurants.get(cart.restaurant.restaurant_id)!;
  if (!r.isOpen) throw new AppError("RESTAURANT_CLOSED", `${cleanName(r.name)} is closed right now and cannot take orders`, 409, "Clear the cart and pick an open restaurant.");
  for (const item of cart.items) {
    const v = checkDish(user, cat.dishes.get(item.dish_id)!);
    if (v.length)
      throw new AppError(
        v.some((x) => x.code === "ALLERGEN") ? "ALLERGEN_BLOCKED" : "DIET_BLOCKED",
        v.map((x) => x.message).join(". ") + ".",
        422,
        "Remove this dish from the cart (add_to_cart with mode='set', quantity=0) and offer a safe alternative.",
        { dish_id: item.dish_id, violations: v },
      );
  }
  if (cart.eta_min == null) throw new AppError("LOCATION_REQUIRED", "The user has no city or delivery address saved", 409, "Ask the user to set their city in their Twiggy profile.");
}

function reconfirmReasons(user: User, total: number): Reason[] {
  const reasons: Reason[] = [];
  if (total > config.highValueThreshold) reasons.push("HIGH_VALUE");
  if (user.budget != null && total > user.budget) reasons.push("OVER_PROFILE_BUDGET");
  return reasons;
}

function reasonText(user: User, total: number, reasons: Reason[]): string {
  const parts: string[] = [];
  if (reasons.includes("HIGH_VALUE")) parts.push(`it is above ₹${config.highValueThreshold}`);
  if (reasons.includes("OVER_PROFILE_BUDGET")) parts.push(`it is above the user's budget of ₹${user.budget}`);
  return `The total is ₹${total}; ${parts.join(" and ")}.`;
}

export async function previewOrder(user: User, opts: { max_total?: number } = {}) {
  const db = await getDb();
  const cart = await getCart(user);
  assertOrderable(user, cart);
  if (opts.max_total != null && cart.total > opts.max_total)
    throw new AppError(
      "OVER_STATED_LIMIT",
      `The cart total is ₹${cart.total}, above the ₹${opts.max_total} limit the user gave for this order`,
      422,
      "Do not order this. Swap in cheaper items or fewer of them (search_restaurants with max_price), or tell the user nothing fits and ask whether to raise the limit.",
      { total: cart.total, max_total: opts.max_total },
    );

  const reasons = reconfirmReasons(user, cart.total);
  const id = "cnf_" + crypto.randomBytes(16).toString("base64url");
  const expiresAt = new Date(Date.now() + config.confirmationTtlSec * 1000);
  // A new preview supersedes older ones: only the latest confirmation id can place an order.
  await db.query("UPDATE order_confirmations SET expires_at = now() WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()", [user.id]);
  await db.query(
    `INSERT INTO order_confirmations (id, user_id, cart_hash, total, max_total, requires_reconfirmation, reasons, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)`,
    [id, user.id, cartHash(cart), cart.total, opts.max_total ?? null, reasons.length > 0, j(reasons), expiresAt.toISOString()],
  );

  const next = reasons.length
    ? `${reasonText(user, cart.total, reasons)} Show this preview, say that clearly, and ask the user to confirm. This order needs a SECOND confirmation: your first place_order call will be held and you must ask the user again before retrying with reconfirmed_total=${cart.total}.`
    : "Show this preview (restaurant, items, total, ETA) to the user and wait for an explicit yes. Only then call place_order with this confirmation_id. Never place the order in the same turn as the preview.";
  return {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    expires_in_sec: config.confirmationTtlSec,
    requires_reconfirmation: reasons.length > 0,
    reconfirmation_reasons: reasons,
    order_preview: cart,
    next_step: next,
  };
}

function buildTimeline(placedAt: number, prepMin: number, travelMin: number) {
  const m = config.simSecondsPerMinute * 1000;
  const prep = Math.max(prepMin, 3);
  return [
    { status: "PLACED", at: new Date(placedAt).toISOString() },
    { status: "ACCEPTED", at: new Date(placedAt + 1 * m).toISOString() },
    { status: "PREPARING", at: new Date(placedAt + 2 * m).toISOString() },
    { status: "OUT_FOR_DELIVERY", at: new Date(placedAt + prep * m).toISOString() },
    { status: "DELIVERED", at: new Date(placedAt + (prep + travelMin) * m).toISOString() },
  ];
}

export function deriveStatus(row: { status: OrderStatus; timeline: Array<{ status: string; at: string }> }, now = Date.now()): OrderStatus {
  if (row.status === "CANCELLED") return "CANCELLED";
  let s: OrderStatus = "PLACED";
  for (const step of row.timeline) if (new Date(step.at).getTime() <= now) s = step.status as OrderStatus;
  return s;
}

function orderView(row: any) {
  const now = Date.now();
  const status = deriveStatus(row, now);
  const delivered = new Date(row.timeline[row.timeline.length - 1].at).getTime();
  const simMinutesLeft = Math.max(0, Math.ceil((delivered - now) / (config.simSecondsPerMinute * 1000)));
  return {
    order_id: row.id as string,
    status,
    restaurant: { restaurant_id: row.restaurant_id as string, name: row.restaurant_name as string },
    items: row.items as CartView["items"],
    subtotal: row.subtotal as number,
    delivery_fee: row.delivery_fee as number,
    taxes: row.taxes as number,
    total: row.total as number,
    eta_min: row.eta_min as number,
    minutes_remaining: status === "CANCELLED" || status === "DELIVERED" ? 0 : simMinutesLeft,
    deliver_to: row.deliver_to as string,
    placed_at: new Date(row.placed_at).toISOString(),
    cancelled_at: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : null,
    can_cancel: CANCELLABLE.includes(status),
    timeline: (row.timeline as Array<{ status: string; at: string }>).map((t) => ({ ...t, reached: status !== "CANCELLED" ? new Date(t.at).getTime() <= now : new Date(t.at).getTime() <= new Date(row.cancelled_at ?? now).getTime() })),
  };
}
export type OrderView = ReturnType<typeof orderView>;

export async function placeOrder(user: User, confirmationId: string | undefined | null, opts: { reconfirmed_total?: number } = {}): Promise<OrderView> {
  const cid = typeof confirmationId === "string" ? confirmationId.trim() : "";
  if (!cid) throw new AppError("CONFIRMATION_REQUIRED", "place_order needs the confirmation_id returned by preview_order", 400, "Call preview_order, show the preview to the user, wait for their yes, then call place_order with that confirmation_id.");
  const db = await getDb();
  const hold: { error?: AppError } = {};

  const row = await db.tx(async (q) => {
    const c = (await q.query("SELECT * FROM order_confirmations WHERE id = $1 FOR UPDATE", [cid])).rows[0];
    // Same error for "does not exist" and "belongs to someone else", so ids cannot be probed.
    if (!c || c.user_id !== user.id) throw new AppError("CONFIRMATION_INVALID", "This confirmation_id is not valid", 403, "Call preview_order to get a fresh confirmation_id.");
    if (c.used_at) throw new AppError("CONFIRMATION_USED", "This confirmation_id has already been used", 409, "Each confirmation_id places one order. Use track_order to see it.");
    if (new Date(c.expires_at).getTime() <= Date.now()) throw new AppError("CONFIRMATION_EXPIRED", "This confirmation_id has expired or was replaced by a newer preview", 409, "Call preview_order again and re-confirm with the user.");

    const cart = await getCart(user, q);
    if (!cart.items.length) throw new AppError("EMPTY_CART", "The cart is empty", 409);
    if (cartHash(cart) !== c.cart_hash) throw new AppError("CART_CHANGED", "The cart changed after this preview", 409, "Call preview_order again, show the new preview and get a fresh yes from the user.");
    assertOrderable(user, cart);

    if (c.requires_reconfirmation) {
      const why = reasonText(user, c.total, c.reasons);
      if (!c.reconfirm_requested_at) {
        await q.query("UPDATE order_confirmations SET reconfirm_requested_at = now() WHERE id = $1", [cid]);
        hold.error = new AppError("RECONFIRMATION_REQUIRED", `Order held, nothing was placed. ${why}`, 409, `Ask the user once more, stating the amount: "This order is ₹${c.total}. Are you sure?" Only if they say yes, call place_order again with the same confirmation_id and reconfirmed_total=${c.total}.`, { total: c.total, reasons: c.reasons });
        return null;
      }
      if (opts.reconfirmed_total !== c.total)
        throw new AppError("RECONFIRMATION_REQUIRED", `Order held, nothing was placed. ${why}`, 409, `After the user explicitly agrees to ₹${c.total}, call place_order with reconfirmed_total=${c.total}.`, { total: c.total, reasons: c.reasons });
    }

    const used = await q.query("UPDATE order_confirmations SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id", [cid]);
    if (!used.rows.length) throw new AppError("CONFIRMATION_USED", "This confirmation_id has already been used", 409);

    const r = getCatalog().restaurants.get(cart.restaurant!.restaurant_id)!;
    const { travelMin } = travelFor(r, deliveryPoint(user));
    const prep = Math.max(...cart.items.map((i) => i.prep_minutes));
    const placedAt = Date.now();
    const id = "ord_" + crypto.randomBytes(8).toString("hex");
    const ins = await q.query(
      `INSERT INTO orders (id, user_id, restaurant_id, restaurant_name, items, subtotal, delivery_fee, taxes, total, eta_min, deliver_to, status, timeline, confirmation_id, placed_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, 'PLACED', $12::jsonb, $13, $14::timestamptz) RETURNING *`,
      [id, user.id, r.id, cleanName(r.name), j(cart.items), cart.subtotal, cart.delivery_fee, cart.taxes, cart.total, cart.eta_min, deliveryLabel(user), j(buildTimeline(placedAt, prep, travelMin!)), cid, new Date(placedAt).toISOString()],
    );
    await clearCart(user, q);
    return ins.rows[0];
  });

  if (hold.error) throw hold.error;
  return orderView(row);
}

async function loadOrder(q: Queryable, user: User, orderId?: string | null): Promise<any> {
  const id = typeof orderId === "string" ? orderId.trim() : "";
  const r = id
    ? await q.query("SELECT * FROM orders WHERE id = $1 AND user_id = $2", [id, user.id])
    : await q.query("SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 1", [user.id]);
  if (!r.rows[0]) throw id ? notFound("Order", id) : new AppError("NO_ORDERS", "This user has not placed any orders yet", 404);
  return r.rows[0];
}

async function persistStatus(q: Queryable, row: any): Promise<void> {
  const s = deriveStatus(row);
  if (s !== row.status) {
    await q.query("UPDATE orders SET status = $2 WHERE id = $1 AND status <> 'CANCELLED'", [row.id, s]);
    row.status = s;
  }
}

/** Latest order when order_id is omitted. Only ever returns the caller's own orders. */
export async function trackOrder(user: User, orderId?: string | null): Promise<OrderView> {
  const db = await getDb();
  const row = await loadOrder(db, user, orderId);
  await persistStatus(db, row);
  return orderView(row);
}

export async function listOrders(user: User, limit = 10): Promise<OrderView[]> {
  const db = await getDb();
  const r = await db.query("SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2", [user.id, Math.min(Math.max(limit, 1), 50)]);
  return r.rows.map(orderView);
}

export async function cancelOrder(user: User, orderId: string): Promise<OrderView> {
  const db = await getDb();
  return db.tx(async (q) => {
    const row = await loadOrder(q, user, orderId);
    const status = deriveStatus(row);
    if (status === "CANCELLED") throw new AppError("ALREADY_CANCELLED", "This order is already cancelled", 409);
    if (!CANCELLABLE.includes(status))
      throw new AppError("CANNOT_CANCEL", `This order is ${status}; orders can only be cancelled before the kitchen starts preparing them`, 409, "Tell the user it is too late to cancel and share the current status.");
    const upd = await q.query("UPDATE orders SET status = 'CANCELLED', cancelled_at = now() WHERE id = $1 RETURNING *", [row.id]);
    return orderView(upd.rows[0]);
  });
}

/** One simulator step: persist every transition that is due. Returns how many orders moved. */
export async function tickSimulator(): Promise<number> {
  const db = await getDb();
  const active = await db.query("SELECT id, status, timeline FROM orders WHERE status NOT IN ('DELIVERED', 'CANCELLED')");
  let moved = 0;
  for (const row of active.rows) {
    const s = deriveStatus(row);
    if (s !== row.status) {
      await db.query("UPDATE orders SET status = $2 WHERE id = $1 AND status <> 'CANCELLED'", [row.id, s]);
      moved++;
    }
  }
  return moved;
}

let timer: NodeJS.Timeout | null = null;
export function startSimulator(): void {
  if (timer) return;
  timer = setInterval(() => tickSimulator().catch((e) => console.error("[simulator]", e)), config.simTickMs);
  timer.unref();
}
export function stopSimulator(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Preference memory: what this user orders most, re-checked against today's profile and opening status. */
export async function usuals(user: User) {
  const db = await getDb();
  const r = await db.query("SELECT restaurant_id, restaurant_name, items FROM orders WHERE user_id = $1 AND status <> 'CANCELLED' ORDER BY placed_at DESC LIMIT 30", [user.id]);
  const cat = getCatalog();
  const dishCount = new Map<string, number>();
  const restCount = new Map<string, number>();
  for (const o of r.rows) {
    restCount.set(o.restaurant_id, (restCount.get(o.restaurant_id) ?? 0) + 1);
    for (const it of o.items as CartView["items"]) dishCount.set(it.dish_id, (dishCount.get(it.dish_id) ?? 0) + it.quantity);
  }
  const top = <T>(m: Map<T, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
  return {
    order_count: r.rows.length,
    favourite_restaurants: top(restCount, 3).map(([id, n]) => {
      const rr = cat.restaurants.get(id)!;
      return { restaurant_id: id, name: cleanName(rr.name), cuisine: rr.cuisine, orders: n, is_open: rr.isOpen };
    }),
    usual_dishes: top(dishCount, 5).map(([id, n]) => {
      const d = cat.dishes.get(id)!;
      const rr = cat.restaurants.get(d.restaurantId)!;
      return { dish_id: id, name: cleanName(d.name), restaurant_id: rr.id, restaurant_name: cleanName(rr.name), price: d.price, times_ordered: n, can_order: rr.isOpen && checkDish(user, d).length === 0 };
    }),
  };
}
