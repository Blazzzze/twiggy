/** Shared plumbing for the eval scripts: start (or connect to) a server, load ground truth, call the API. */
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";

export interface Intent {
  id: number;
  profile: { diet: string; allergens: string[]; city: string; budget?: number };
  text: string;
  expect: Record<string, unknown>;
}

export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
}

export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  is_open: boolean;
}

const dataDir = process.env.DATA_DIR ?? "data";
const read = <T>(f: string): T => JSON.parse(fs.readFileSync(path.resolve(dataDir, f), "utf8"));

/** Ground truth straight from the dataset files, independent of anything the server says. */
export function loadTruth() {
  const dishes = new Map(read<RawDish[]>("dishes.json").map((d) => [d.id, d]));
  const restaurants = new Map(read<RawRestaurant[]>("restaurants.json").map((r) => [r.id, r]));
  const intents = read<Intent[]>("intents.json");
  return { dishes, restaurants, intents };
}

export function dietOk(diet: string, d: RawDish): boolean {
  if (diet === "nonveg") return true;
  if (diet === "eggetarian") return d.veg_type !== "nonveg";
  if (diet === "veg") return d.veg_type === "veg";
  if (diet === "jain") return d.veg_type === "veg" && d.jain_friendly;
  return false;
}

export function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
}
export const flag = (name: string) => process.argv.includes(`--${name}`);

/** Uses --base <url> if given, otherwise boots this repo's server on a random port with an in-memory database. */
export async function getServer(): Promise<{ base: string; local: boolean; stop: () => Promise<void> }> {
  const base = arg("base") ?? process.env.EVAL_BASE_URL;
  if (base) return { base: base.replace(/\/+$/, ""), local: false, stop: async () => {} };
  process.env.PGLITE_DIR ??= "memory://";
  process.env.RATE_LIMITS ??= "off";
  process.env.SIM_SECONDS_PER_MINUTE ??= "0.2";
  const { bootstrap } = await import("../src/bootstrap.js");
  const { createApp } = await import("../src/http/app.js");
  const { closeDb } = await import("../src/db/index.js");
  await bootstrap();
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    local: true,
    stop: async () => {
      await new Promise((r) => server.close(r));
      await closeDb();
    },
  };
}

export async function http(base: string, method: string, p: string, body?: unknown, token?: string): Promise<{ status: number; json: any }> {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
export const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

/** Replaces the text between two HTML comment markers in a file. */
export function writeBetweenMarkers(file: string, marker: string, content: string): boolean {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8");
  const start = `<!-- ${marker}:START -->`;
  const end = `<!-- ${marker}:END -->`;
  const a = text.indexOf(start);
  const b = text.indexOf(end);
  if (a < 0 || b < 0) return false;
  fs.writeFileSync(file, text.slice(0, a + start.length) + "\n" + content.trim() + "\n" + text.slice(b));
  return true;
}
