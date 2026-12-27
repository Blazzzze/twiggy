/** Restaurant and dish search, plus menus. Everything is filtered through the user's guardrail profile. */
import { getCatalog, type Dish, type Restaurant } from "../catalog.js";
import { AppError, notFound } from "../errors.js";
import { haversineKm, travelMinutes, type LatLng } from "../geo.js";
import { dishAllergens } from "../guardrails/allergens.js";
import { checkDish } from "../guardrails/policy.js";
import { cleanName, sanitizeText } from "../guardrails/sanitize.js";
import { deliveryPoint, type User } from "./users.js";

// ---------- text matching ----------

const STOPWORDS = new Set(
  `a an the some something anything food foods dish dishes meal meals order get me i want need please for with without and or of from in to my near nearby
   good best nice great tasty yummy restaurant restaurants place places item items any option options indian cuisine eat have like would can you find show
   spicy spice hot mild medium cheap affordable budget veg vegetarian nonveg non jain light heavy quick fast tasty lunch dinner breakfast brunch tonight today now
   under below less than rs inr rupees minutes mins min free no not allergic allergy whatever recommend recommended popular famous top rated
   one two three four five six seven eight nine ten people person persons us plate plates portion portions`.split(/\s+/),
);

const PHRASES: Array<[RegExp, string]> = [
  [/\bsouth[- ]indian\b/g, "southindian"],
  [/\bnorth[- ]indian\b/g, "northindian"],
  [/\bstreet[- ]food\b/g, "streetfood"],
  [/\bindo[- ]chinese\b/g, "chinese"],
  [/\bsea[- ]food\b/g, "seafood"],
];

/** Words that mean a cuisine rather than (or as well as) a dish. */
const CUISINE_WORDS: Record<string, string> = {
  southindian: "South Indian",
  tiffin: "South Indian",
  northindian: "North Indian",
  punjabi: "North Indian",
  mughlai: "North Indian",
  chinese: "Chinese",
  streetfood: "Street Food",
  chaat: "Street Food",
  snack: "Street Food",
  snacks: "Street Food",
  healthy: "Healthy",
  diet: "Healthy",
  seafood: "Seafood",
  coastal: "Seafood",
  biryani: "Biryani",
  biryanis: "Biryani",
  biriyani: "Biryani",
  dessert: "Desserts",
  desserts: "Desserts",
  sweet: "Desserts",
  sweets: "Desserts",
  mithai: "Desserts",
};

export function tokenize(text: string): string[] {
  let t = text.toLowerCase();
  for (const [re, rep] of PHRASES) t = t.replace(re, rep);
  return t.split(/[^a-z0-9]+/).filter(Boolean);
}

export const queryTokens = (text: string) => tokenize(text).filter((t) => !STOPWORDS.has(t));

function lev(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0];
    prev[0] = i;
    for (let k = 1; k <= b.length; k++) {
      const tmp = prev[k];
      prev[k] = Math.min(prev[k] + 1, prev[k - 1] + 1, last + (a[i - 1] === b[k - 1] ? 0 : 1));
      last = tmp;
    }
  }
  return prev[b.length];
}

const stem = (t: string) => (t.length > 3 ? t.replace(/(es|s)$/, "") : t);

/** Tolerant token equality: plurals, prefixes ("bir" won't match, "paneer" ~ "panner"), small typos. */
export function tokenMatches(q: string, t: string): boolean {
  if (q === t) return true;
  if (/^\d+$/.test(q) || /^\d+$/.test(t)) return false;
  const a = stem(q);
  const b = stem(t);
  if (a === b) return true;
  if (a.length >= 4 && b.startsWith(a)) return true;
  const budget = a.length >= 7 ? 2 : a.length >= 5 ? 1 : 0;
  return budget > 0 && lev(a, b) <= budget;
}

const nameTokenCache = new Map<string, string[]>();
function nameTokens(id: string, name: string): string[] {
  let t = nameTokenCache.get(id);
  if (!t) nameTokenCache.set(id, (t = tokenize(name)));
  return t;
}

/** How many query tokens this dish satisfies, either by name or because the word names the restaurant's cuisine. */
function dishMatchCount(q: string[], dish: Dish, r: Restaurant): number {
  const nt = nameTokens(dish.id, dish.name);
  return q.filter((tok) => CUISINE_WORDS[tok] === r.cuisine || nt.some((n) => tokenMatches(tok, n))).length;
}

function restaurantNameMatchCount(q: string[], r: Restaurant): number {
  const nt = nameTokens(r.id, r.name);
  return q.filter((tok) => nt.some((n) => tok === n || tokenMatches(tok, n))).length;
}

export function resolveCuisine(input: string | undefined): string | null | undefined {
  if (!input?.trim()) return undefined;
  const cuisines = getCatalog().cuisines;
  const want = input.trim().toLowerCase();
  const exact = cuisines.find((c) => c.toLowerCase() === want);
  if (exact) return exact;
  for (const tok of tokenize(want)) if (CUISINE_WORDS[tok]) return CUISINE_WORDS[tok];
  return cuisines.find((c) => c.toLowerCase().startsWith(want) || want.startsWith(c.toLowerCase())) ?? null;
}

// ---------- views ----------

export interface DishView {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  eta_min: number | null;
  rating: number;
}

export function dishView(d: Dish, travelMin: number | null): DishView {
  return {
    dish_id: d.id,
    name: cleanName(d.name),
    price: d.price,
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens: dishAllergens(d).all,
    prep_minutes: d.prepMinutes,
    eta_min: travelMin == null ? null : d.prepMinutes + travelMin,
    rating: d.rating,
  };
}

export interface RestaurantView {
  restaurant_id: string;
  name: string;
  cuisine: string;
  city: string;
  rating: number;
  price_band: number;
  is_open: boolean;
  open_hours: string;
  distance_km: number | null;
  travel_min: number | null;
  description: string;
}

export function travelFor(r: Restaurant, point: LatLng | null): { distanceKm: number | null; travelMin: number | null } {
  if (!point) return { distanceKm: null, travelMin: null };
  const km = haversineKm(point, r);
  return { distanceKm: Math.round(km * 10) / 10, travelMin: travelMinutes(km) };
}

export function restaurantView(r: Restaurant, point: LatLng | null): RestaurantView {
  const t = travelFor(r, point);
  return {
    restaurant_id: r.id,
    name: cleanName(r.name),
    cuisine: r.cuisine,
    city: r.city,
    rating: r.rating,
    price_band: r.priceBand,
    is_open: r.isOpen,
    open_hours: r.openHours,
    distance_km: t.distanceKm,
    travel_min: t.travelMin,
    description: sanitizeText(r.description).text,
  };
}

// ---------- search ----------

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_min?: number;
  min_spice?: number;
  max_spice?: number;
  include_closed?: boolean;
  sort_by?: "relevance" | "rating" | "eta" | "price";
  limit?: number;
  dishes_per_restaurant?: number;
}

interface Hit {
  r: Restaurant;
  travelMin: number | null;
  dishes: Array<{ d: Dish; score: number }>;
  nameScore: number;
}

function passesDishFilters(d: Dish, f: SearchFilters, travelMin: number | null): boolean {
  if (f.max_price != null && d.price > f.max_price) return false;
  if (f.veg_only && d.vegType !== "veg") return false;
  if (f.min_spice != null && d.spiceLevel < f.min_spice) return false;
  if (f.max_spice != null && d.spiceLevel > f.max_spice) return false;
  if (f.max_eta_min != null && (travelMin == null || d.prepMinutes + travelMin > f.max_eta_min)) return false;
  return true;
}

export function searchRestaurants(user: User, f: SearchFilters) {
  const cat = getCatalog();
  const point = deliveryPoint(user);
  const notes: string[] = [];
  const q = f.query ? queryTokens(f.query) : [];
  const cuisine = resolveCuisine(f.cuisine);
  if (cuisine === null) notes.push(`Unknown cuisine '${f.cuisine}'. Available cuisines: ${cat.cuisines.join(", ")}.`);

  let pool = [...cat.restaurants.values()];
  if (user.city && cat.cities.includes(user.city)) pool = pool.filter((r) => r.city === user.city);
  else if (point) pool = pool.filter((r) => haversineKm(point, r) <= 30);
  else notes.push("The user has no city or address saved, so results cover every city and have no ETA. Ask the user for their city.");
  if (user.city && !cat.cities.includes(user.city) && !point) notes.push(`Twiggy does not deliver in '${user.city}' yet. Cities served: ${cat.cities.join(", ")}.`);

  const blocked = new Map<string, string>();
  let blockedCount = 0;
  const closedMatches: string[] = [];

  const run = (relaxed: boolean): Hit[] => {
    const hits: Hit[] = [];
    blocked.clear();
    blockedCount = 0;
    closedMatches.length = 0;
    for (const r of pool) {
      if (cuisine && r.cuisine !== cuisine) continue;
      if (cuisine === null) continue;
      if (f.min_rating != null && r.rating < f.min_rating) continue;
      const { travelMin } = travelFor(r, point);
      const nameCount = q.length ? restaurantNameMatchCount(q, r) : 0;
      // A query names the restaurant itself when at least two of its words (e.g. "dosa" + "7") hit the name.
      const nameFull = q.length >= 2 && nameCount === q.length;
      const need = relaxed ? Math.max(1, Math.ceil(q.length / 2)) : q.length;
      const scored: Array<{ d: Dish; score: number }> = [];
      for (const d of cat.menu(r.id)) {
        if (!passesDishFilters(d, f, travelMin)) continue;
        const score = q.length === 0 || nameFull ? 0 : dishMatchCount(q, d, r);
        if (q.length && !nameFull && score < need) continue;
        const violations = checkDish(user, d);
        if (violations.length) {
          blockedCount++;
          if (blocked.size < 4) blocked.set(cleanName(d.name).replace(/\s*\((Special|Combo|Regular|Large)\)$/, ""), violations[0].message);
          continue;
        }
        scored.push({ d, score });
      }
      const partialName = relaxed && q.length >= 2 && nameCount >= Math.ceil(q.length / 2);
      if (!scored.length && !partialName) continue;
      if (!r.isOpen && !f.include_closed) {
        closedMatches.push(cleanName(r.name));
        continue;
      }
      hits.push({ r, travelMin, dishes: scored, nameScore: nameFull ? 2 : q.length ? nameCount / q.length : 0 });
    }
    return hits;
  };

  let hits = run(false);
  let matchQuality: "exact" | "partial" | "none" = hits.length ? "exact" : "none";
  if (!hits.length && q.length >= 2) {
    const keepBlocked = new Map(blocked);
    const keepBlockedCount = blockedCount;
    const keepClosed = [...closedMatches];
    hits = run(true);
    if (hits.length) {
      matchQuality = "partial";
      notes.push(`Nothing matched all of '${f.query}'. These are partial matches; check them against what the user asked for and say so.`);
    }
    // Report what the exact search hid, since that is what the user actually asked for.
    if (keepBlockedCount) {
      blocked.clear();
      keepBlocked.forEach((v, k) => blocked.set(k, v));
      blockedCount = keepBlockedCount;
    }
    if (keepClosed.length) closedMatches.splice(0, closedMatches.length, ...keepClosed);
  }

  const sort = f.sort_by ?? "relevance";
  const perRestaurant = Math.min(Math.max(f.dishes_per_restaurant ?? 4, 1), 10);
  const view = hits.map((h) => {
    const dishes = [...h.dishes].sort((a, b) => {
      if (sort === "price") return a.d.price - b.d.price;
      if (sort === "eta") return a.d.prepMinutes - b.d.prepMinutes || b.d.rating - a.d.rating;
      return b.score - a.score || b.d.rating - a.d.rating || a.d.price - b.d.price;
    });
    const etas = h.dishes.map((x) => x.d.prepMinutes);
    const prices = h.dishes.map((x) => x.d.price);
    return {
      ...restaurantView(h.r, point),
      eta_min: h.travelMin == null || !etas.length ? null : Math.min(...etas) + h.travelMin,
      matching_dish_count: h.dishes.length,
      min_price: prices.length ? Math.min(...prices) : null,
      matching_dishes: dishes.slice(0, perRestaurant).map((x) => dishView(x.d, h.travelMin)),
      _name: h.nameScore,
    };
  });
  view.sort((a, b) => {
    if (sort === "rating") return b.rating - a.rating;
    if (sort === "eta") return (a.eta_min ?? 1e9) - (b.eta_min ?? 1e9) || b.rating - a.rating;
    if (sort === "price") return (a.min_price ?? 1e9) - (b.min_price ?? 1e9) || b.rating - a.rating;
    return b._name - a._name || b.rating - a.rating || (a.eta_min ?? 1e9) - (b.eta_min ?? 1e9);
  });

  if (blockedCount) {
    const ex = [...blocked.entries()].map(([name, why]) => `${name} (${why.replace(/^.*? (contains|very likely contains|is) /, "$1 ").replace(/;.*$/, "")})`);
    notes.push(
      `Hidden for the user's safety: ${blockedCount} matching dish(es) conflict with their diet or allergens, e.g. ${ex.join("; ")}. Never offer or order these; explain and suggest the safe options instead.`,
    );
  }
  if (closedMatches.length) notes.push(`Closed right now, cannot take orders: ${[...new Set(closedMatches)].slice(0, 5).join(", ")}.`);
  // Not every city has every cuisine (e.g. no Chinese in Hyderabad), which is worth saying outright.
  const here = [...new Set(pool.map((r) => r.cuisine))].sort();
  const wanted = new Set<string>([...(cuisine ? [cuisine] : []), ...q.map((t) => CUISINE_WORDS[t]).filter(Boolean)]);
  const where = user.city || "the user's area";
  for (const c of wanted) if (!here.includes(c)) notes.push(`There are no ${c} restaurants in ${where}. Cuisines available there: ${here.join(", ") || "none"}.`);
  if (!view.length)
    notes.push(
      `Nothing in ${where} fits all of these filters. Tell the user plainly, then offer to relax one filter (price, ETA, spice or cuisine) or suggest another cuisine available there (${here.join(", ") || "none"}). Do not order something that breaks their constraints.`,
    );

  const limit = Math.min(Math.max(f.limit ?? 5, 1), 20);
  return {
    restaurants: view.slice(0, limit).map(({ _name, min_price, ...rest }) => rest),
    total_matches: view.length,
    match_quality: matchQuality,
    applied_profile: { diet: user.diet, allergens: user.allergens, city: user.city, budget: user.budget },
    notes,
  };
}

// ---------- menu ----------

export interface MenuFilters {
  query?: string;
  max_price?: number;
  veg_only?: boolean;
  min_spice?: number;
  max_spice?: number;
  only_orderable?: boolean;
}

export function getMenu(user: User, restaurantId: string, f: MenuFilters = {}) {
  const cat = getCatalog();
  const r = cat.restaurants.get(String(restaurantId ?? "").trim().toUpperCase());
  if (!r) throw notFound("Restaurant", restaurantId);
  const point = deliveryPoint(user);
  const { travelMin } = travelFor(r, point);
  const q = f.query ? queryTokens(f.query) : [];
  const items = cat
    .menu(r.id)
    .filter((d) => passesDishFilters(d, f, travelMin) && (!q.length || dishMatchCount(q, d, r) === q.length))
    .map((d) => {
      const v = checkDish(user, d);
      return { ...dishView(d, travelMin), can_order: r.isOpen && v.length === 0, ...(v.length ? { blocked_reason: v.map((x) => x.message).join(". ") } : {}) };
    })
    .filter((i) => !f.only_orderable || i.can_order)
    .sort((a, b) => Number(b.can_order) - Number(a.can_order) || b.rating - a.rating);
  const notes: string[] = [];
  if (!r.isOpen) notes.push("This restaurant is closed right now and cannot take orders.");
  const blockedN = items.filter((i) => i.blocked_reason).length;
  if (blockedN) notes.push(`${blockedN} item(s) have can_order=false because they conflict with the user's diet or allergens. Never offer or add them.`);
  if (user.city && r.city !== user.city) notes.push(`This restaurant is in ${r.city}; the user is in ${user.city}. Delivery from here would be very slow.`);
  return { restaurant: restaurantView(r, point), items, item_count: items.length, notes };
}

export function requireDish(dishId: string): { dish: Dish; restaurant: Restaurant } {
  const cat = getCatalog();
  const dish = cat.dishes.get(String(dishId ?? "").trim().toUpperCase());
  if (!dish) throw new AppError("DISH_NOT_FOUND", `Dish '${dishId}' does not exist`, 404, "Use a dish_id returned by search_restaurants or get_menu, e.g. D0001.");
  return { dish, restaurant: cat.restaurants.get(dish.restaurantId)! };
}
