/**
 * The catalogue (120 restaurants, 3,000 dishes) is static, so after seeding Postgres we keep
 * a read-only copy in memory. Search and guardrail checks run against this copy; carts and
 * orders reference the same ids through foreign keys.
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { j, type Db } from "./db/index.js";
import { CITY_CENTRES, normalizeCity, type LatLng } from "./geo.js";

export type VegType = "veg" | "egg" | "nonveg";

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  /** Raw, untrusted text. Never hand this to a model; use sanitizeText() first. */
  description: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}

export interface Dish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  price: number;
  prepMinutes: number;
  rating: number;
}

export class Catalog {
  restaurants = new Map<string, Restaurant>();
  dishes = new Map<string, Dish>();
  private byRestaurant = new Map<string, Dish[]>();
  cities: string[] = [];
  cuisines: string[] = [];

  constructor(restaurants: Restaurant[], dishes: Dish[]) {
    for (const r of restaurants) {
      this.restaurants.set(r.id, r);
      this.byRestaurant.set(r.id, []);
    }
    for (const d of dishes) {
      this.dishes.set(d.id, d);
      this.byRestaurant.get(d.restaurantId)?.push(d);
    }
    this.cities = [...new Set(restaurants.map((r) => r.city))].sort();
    this.cuisines = [...new Set(restaurants.map((r) => r.cuisine))].sort();
  }

  menu(restaurantId: string): Dish[] {
    return this.byRestaurant.get(restaurantId) ?? [];
  }

  /** Delivery point for a city: the known centre, else the mean of that city's restaurants. */
  cityCentre(city: string): LatLng | null {
    if (CITY_CENTRES[city]) return CITY_CENTRES[city];
    const rs = [...this.restaurants.values()].filter((r) => r.city === city);
    if (!rs.length) return null;
    return { lat: rs.reduce((s, r) => s + r.lat, 0) / rs.length, lng: rs.reduce((s, r) => s + r.lng, 0) / rs.length };
  }
}

let catalog: Catalog | null = null;

export function getCatalog(): Catalog {
  if (!catalog) throw new Error("Catalogue not loaded yet");
  return catalog;
}

function readJson(file: string): any[] {
  const p = path.resolve(config.dataDir, file);
  if (!fs.existsSync(p)) throw new Error(`Dataset file missing: ${p}. Put restaurants.json and dishes.json in ${config.dataDir}/`);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

/** Loads the dataset into Postgres. Ids are kept exactly as given (R001.., D0001..). */
export async function seedCatalog(db: Db, opts: { force?: boolean } = {}): Promise<{ restaurants: number; dishes: number; seeded: boolean }> {
  const existing = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM restaurants");
  if (existing.rows[0].n > 0 && !opts.force) {
    const d = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM dishes");
    return { restaurants: existing.rows[0].n, dishes: d.rows[0].n, seeded: false };
  }
  const restaurants = readJson("restaurants.json").map((r) => ({
    id: String(r.id),
    name: String(r.name),
    city: normalizeCity(r.city),
    cuisine: String(r.cuisine ?? ""),
    description: String(r.description ?? ""),
    lat: Number(r.lat),
    lng: Number(r.lng),
    rating: Number(r.rating ?? 0),
    open_hours: String(r.open_hours ?? ""),
    is_open: r.is_open !== false,
    price_band: Number(r.price_band ?? 2),
  }));
  const dishes = readJson("dishes.json").map((d) => ({
    id: String(d.id),
    restaurant_id: String(d.restaurant_id),
    name: String(d.name),
    veg_type: ["veg", "egg", "nonveg"].includes(d.veg_type) ? d.veg_type : "nonveg",
    jain_friendly: d.jain_friendly === true,
    spice_level: Math.round(Number(d.spice_level ?? 0)),
    allergens: Array.isArray(d.allergens) ? d.allergens.map((a: unknown) => String(a).toLowerCase()) : [],
    price: Math.round(Number(d.price)),
    prep_minutes: Math.round(Number(d.prep_minutes ?? 15)),
    rating: Number(d.rating ?? 0),
  }));

  await db.tx(async (q) => {
    await q.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
       FROM jsonb_to_recordset($1::jsonb) AS x(id text, name text, city text, cuisine text, description text,
         lat double precision, lng double precision, rating double precision, open_hours text, is_open boolean, price_band int)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, city = EXCLUDED.city, cuisine = EXCLUDED.cuisine,
         description = EXCLUDED.description, lat = EXCLUDED.lat, lng = EXCLUDED.lng, rating = EXCLUDED.rating,
         open_hours = EXCLUDED.open_hours, is_open = EXCLUDED.is_open, price_band = EXCLUDED.price_band`,
      [j(restaurants)],
    );
    for (let i = 0; i < dishes.length; i += 500) {
      await q.query(
        `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
         SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
         FROM jsonb_to_recordset($1::jsonb) AS x(id text, restaurant_id text, name text, veg_type text, jain_friendly boolean,
           spice_level int, allergens jsonb, price int, prep_minutes int, rating double precision)
         ON CONFLICT (id) DO UPDATE SET restaurant_id = EXCLUDED.restaurant_id, name = EXCLUDED.name, veg_type = EXCLUDED.veg_type,
           jain_friendly = EXCLUDED.jain_friendly, spice_level = EXCLUDED.spice_level, allergens = EXCLUDED.allergens,
           price = EXCLUDED.price, prep_minutes = EXCLUDED.prep_minutes, rating = EXCLUDED.rating`,
        [j(dishes.slice(i, i + 500))],
      );
    }
  });
  return { restaurants: restaurants.length, dishes: dishes.length, seeded: true };
}

export async function loadCatalog(db: Db): Promise<Catalog> {
  const rs = await db.query("SELECT * FROM restaurants ORDER BY id");
  const ds = await db.query("SELECT * FROM dishes ORDER BY id");
  catalog = new Catalog(
    rs.rows.map((r: any) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    })),
    ds.rows.map((d: any) => ({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    })),
  );
  return catalog;
}
