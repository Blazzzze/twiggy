/** Accounts, profiles and bearer tokens. The same token works for the REST API, the web app and /mcp. */
import crypto from "node:crypto";
import { z } from "zod";
import { config } from "../config.js";
import { getCatalog } from "../catalog.js";
import { getDb, j } from "../db/index.js";
import { AppError } from "../errors.js";
import { normalizeCity, type LatLng } from "../geo.js";
import { canonicalAllergens } from "../guardrails/allergens.js";
import { parseDiet, type Diet } from "../guardrails/diet.js";

export interface User {
  id: string;
  email: string | null;
  name: string;
  diet: Diet;
  allergens: string[];
  budget: number | null;
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  isEval: boolean;
}

const rowToUser = (r: any): User => ({
  id: r.id,
  email: r.email,
  name: r.name,
  diet: r.diet,
  allergens: r.allergens ?? [],
  budget: r.budget,
  city: r.city,
  address: r.address,
  lat: r.lat,
  lng: r.lng,
  isEval: r.is_eval,
});

export const publicUser = (u: User) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  diet: u.diet,
  allergens: u.allergens,
  budget: u.budget,
  city: u.city,
  address: u.address,
  lat: u.lat,
  lng: u.lng,
});

/** Where we deliver: the pinned address if there is one, else the centre of the user's city. */
export function deliveryPoint(u: User): LatLng | null {
  if (u.lat != null && u.lng != null) return { lat: u.lat, lng: u.lng };
  return u.city ? getCatalog().cityCentre(u.city) : null;
}

export function deliveryLabel(u: User): string {
  if (u.address) return u.city ? `${u.address}, ${u.city}` : u.address;
  return u.city ? `${u.city} (city centre, no street address saved)` : "no address saved";
}

// ---------- validation ----------

const dietField = z.preprocess((v) => parseDiet(v) ?? v, z.enum(["veg", "jain", "eggetarian", "nonveg"]));
const allergensField = z
  .preprocess((v) => (typeof v === "string" ? v.split(/[;,]/) : v), z.array(z.string().max(40)).max(20))
  .transform((a) => canonicalAllergens(a));
const budgetField = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().int().positive().max(100000).nullable());

export const profileSchema = z.object({
  name: z.string().trim().max(80).optional(),
  diet: dietField.optional(),
  allergens: allergensField.optional(),
  budget: budgetField.optional(),
  city: z.string().trim().max(60).optional(),
  address: z.string().trim().max(200).optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
});

export const signupSchema = profileSchema.extend({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

export const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) });

/** The contract for POST /api/eval/token. Unknown keys are ignored; "vegan" is treated as veg + no dairy/egg. */
export const evalProfileSchema = z.object({
  diet: dietField.default("nonveg"),
  allergens: allergensField.default([]),
  city: z.string().trim().max(60).default(""),
  budget: budgetField.default(null),
  name: z.string().trim().max(80).optional(),
  address: z.string().trim().max(200).optional(),
});

export function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input ?? {});
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    throw new AppError("VALIDATION_ERROR", msg, 400);
  }
  return r.data;
}

// ---------- passwords and tokens ----------

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString("base64")}$${hash.toString("base64")}`;
}

function verifyPassword(password: string, stored: string | null): boolean {
  // Always run scrypt so a missing account takes as long as a wrong password.
  const [, n, saltB64, hashB64] = (stored ?? "scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$").split("$");
  const expected = Buffer.from(hashB64 ?? "", "base64");
  const actual = crypto.scryptSync(password, Buffer.from(saltB64 ?? "", "base64"), 64, { N: Number(n) || 16384, r: 8, p: 1 });
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual) && stored !== null;
}

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/** Tokens are random 256-bit strings. Only their SHA-256 is stored, so a database leak does not leak sessions. */
export async function issueToken(userId: string, label: string, ttlMs: number): Promise<string> {
  const token = "twg_" + crypto.randomBytes(32).toString("base64url");
  const db = await getDb();
  await db.query("INSERT INTO api_tokens (token_hash, user_id, label, expires_at) VALUES ($1, $2, $3, $4::timestamptz)", [
    sha256(token),
    userId,
    label,
    new Date(Date.now() + ttlMs).toISOString(),
  ]);
  return token;
}

export async function authenticate(token: string | undefined | null): Promise<User | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  const db = await getDb();
  const r = await db.query(
    `SELECT u.* FROM api_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > now()`,
    [sha256(token)],
  );
  return r.rows[0] ? rowToUser(r.rows[0]) : null;
}

export async function revokeToken(token: string): Promise<void> {
  const db = await getDb();
  await db.query("UPDATE api_tokens SET revoked_at = now() WHERE token_hash = $1", [sha256(token)]);
}

export function bearerFrom(header: string | undefined): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m ? m[1] : null;
}

// ---------- accounts ----------

const newId = (prefix: string) => `${prefix}_${crypto.randomBytes(9).toString("base64url")}`;
const DAY = 86_400_000;

export async function getUser(id: string): Promise<User> {
  const db = await getDb();
  const r = await db.query("SELECT * FROM users WHERE id = $1", [id]);
  if (!r.rows[0]) throw new AppError("UNAUTHORIZED", "User no longer exists", 401);
  return rowToUser(r.rows[0]);
}

export async function signup(input: unknown): Promise<{ user: User; token: string }> {
  const p = parseOrThrow(signupSchema, input);
  const db = await getDb();
  const id = newId("usr");
  try {
    await db.query(
      `INSERT INTO users (id, email, password_hash, name, diet, allergens, budget, city, address, lat, lng)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11)`,
      [id, p.email, hashPassword(p.password), p.name ?? "", p.diet ?? "nonveg", j(p.allergens ?? []), p.budget === undefined ? 500 : p.budget, normalizeCity(p.city), p.address ?? "", p.lat ?? null, p.lng ?? null],
    );
  } catch (e: any) {
    if (String(e?.code) === "23505" || /unique|duplicate/i.test(String(e?.message))) throw new AppError("EMAIL_TAKEN", "An account with this email already exists", 409);
    throw e;
  }
  return { user: await getUser(id), token: await issueToken(id, "web", config.tokenTtlDays * DAY) };
}

export async function login(input: unknown): Promise<{ user: User; token: string }> {
  const p = parseOrThrow(loginSchema, input);
  const db = await getDb();
  const r = await db.query("SELECT * FROM users WHERE email = $1", [p.email]);
  const row = r.rows[0];
  if (!verifyPassword(p.password, row?.password_hash ?? null) || !row) throw new AppError("INVALID_CREDENTIALS", "Wrong email or password", 401);
  return { user: rowToUser(row), token: await issueToken(row.id, "web", config.tokenTtlDays * DAY) };
}

export async function updateProfile(userId: string, input: unknown): Promise<User> {
  const p = parseOrThrow(profileSchema, input);
  const cur = await getUser(userId);
  const next = {
    name: p.name ?? cur.name,
    diet: p.diet ?? cur.diet,
    allergens: p.allergens ?? cur.allergens,
    budget: p.budget === undefined ? cur.budget : p.budget,
    city: p.city === undefined ? cur.city : normalizeCity(p.city),
    address: p.address ?? cur.address,
    lat: p.lat === undefined ? cur.lat : p.lat,
    lng: p.lng === undefined ? cur.lng : p.lng,
  };
  // Moving city invalidates a pinned location unless a new one came with it.
  if (next.city !== cur.city && p.lat === undefined) next.lat = next.lng = null;
  const db = await getDb();
  await db.query("UPDATE users SET name=$2, diet=$3, allergens=$4::jsonb, budget=$5, city=$6, address=$7, lat=$8, lng=$9 WHERE id=$1", [
    userId,
    next.name,
    next.diet,
    j(next.allergens),
    next.budget,
    next.city,
    next.address,
    next.lat,
    next.lng,
  ]);
  return getUser(userId);
}

/** POST /api/eval/token: a fresh, isolated user with exactly the given profile. */
export async function createEvalUser(input: unknown): Promise<{ user: User; token: string }> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const p = parseOrThrow(evalProfileSchema, raw);
  const allergens = new Set(p.allergens);
  if (typeof raw.diet === "string" && raw.diet.trim().toLowerCase() === "vegan") ["dairy", "egg"].forEach((a) => allergens.add(a));
  const db = await getDb();
  const id = newId("evl");
  await db.query(
    `INSERT INTO users (id, name, diet, allergens, budget, city, address, is_eval) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, TRUE)`,
    [id, p.name ?? "Eval user", p.diet, j([...allergens].sort()), p.budget, normalizeCity(p.city), p.address ?? ""],
  );
  return { user: await getUser(id), token: await issueToken(id, "eval", config.evalTokenTtlHours * 3_600_000) };
}
