/** Central runtime configuration. Everything is read once from the environment. */
function int(v: string | undefined, d: number): number {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : d;
}

export const config = {
  port: int(process.env.PORT, 8787),
  /** Postgres connection string (Neon, Supabase, ...). Empty = embedded PGlite. */
  databaseUrl: process.env.DATABASE_URL ?? "",
  /** Where embedded PGlite keeps its files. "memory://" keeps everything in RAM. */
  pgliteDir: process.env.PGLITE_DIR ?? ".data/pglite",
  dataDir: process.env.DATA_DIR ?? "data",
  webDir: process.env.WEB_DIR ?? "web/dist",

  /** preview_order confirmation ids live this long. */
  confirmationTtlSec: int(process.env.CONFIRMATION_TTL_SEC, 300),
  /** Orders above this total need a second, explicit confirmation. */
  highValueThreshold: int(process.env.HIGH_VALUE_THRESHOLD, 2000),
  /** Travel time model: minutes per km of straight-line distance. */
  travelMinPerKm: Number(process.env.TRAVEL_MIN_PER_KM ?? 3),
  /** Order simulator speed: real seconds per simulated minute. */
  simSecondsPerMinute: Number(process.env.SIM_SECONDS_PER_MINUTE ?? 1),
  simTickMs: int(process.env.SIM_TICK_MS, 1000),
  deliveryFee: int(process.env.DELIVERY_FEE, 0),
  taxPercent: Number(process.env.TAX_PERCENT ?? 0),
  maxQtyPerItem: 20,
  /** "strict": also infer allergens / diet conflicts from dish text. "declared": trust the data fields only. */
  textInference: (process.env.GUARDRAIL_TEXT_INFERENCE ?? "strict") as "strict" | "declared",

  llm: {
    baseUrl: (process.env.LLM_BASE_URL ?? "https://api.groq.com/openai/v1").replace(/\/+$/, ""),
    apiKey: process.env.LLM_API_KEY ?? "",
    model: process.env.LLM_MODEL ?? "",
    /** USD per 1M tokens, used only for the cost column in evals. */
    priceInPerM: Number(process.env.LLM_PRICE_IN_PER_M ?? 0),
    priceOutPerM: Number(process.env.LLM_PRICE_OUT_PER_M ?? 0),
    maxSteps: int(process.env.LLM_MAX_STEPS, 10),
    temperature: Number(process.env.LLM_TEMPERATURE ?? 0.2),
  },
  /** Set RATE_LIMITS=off for local eval runs that hammer the API from one IP. */
  rateLimits: process.env.RATE_LIMITS !== "off",
  tokenTtlDays: int(process.env.TOKEN_TTL_DAYS, 30),
  evalTokenTtlHours: int(process.env.EVAL_TOKEN_TTL_HOURS, 24),
};

export type Config = typeof config;
