/** Express app: REST commerce API, eval-token endpoint, Genie chat (SSE), MCP endpoint and the built web app. */
import fs from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { getConversation, runTurn } from "../agent/genie.js";
import { llmConfigured } from "../agent/llm.js";
import { mealPeriod } from "../agent/prompt.js";
import { getCatalog } from "../catalog.js";
import { config } from "../config.js";
import { AppError } from "../errors.js";
import { handleMcpOther, handleMcpPost } from "../mcp/http.js";
import { addToCart, clearCart, getCart, removeFromCart } from "../services/cart.js";
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder, usuals } from "../services/orders.js";
import { getMenu, searchRestaurants, type SearchFilters } from "../services/search.js";
import { authenticate, bearerFrom, createEvalUser, login, publicUser, revokeToken, signup, updateProfile, type User } from "../services/users.js";

type Authed = Request & { user: User; token: string };
const wrap = (fn: (req: any, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);

async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = bearerFrom(req.headers.authorization);
    const user = await authenticate(token);
    if (!user) throw new AppError("UNAUTHORIZED", "Missing or invalid bearer token", 401);
    (req as Authed).user = user;
    (req as Authed).token = token!;
    next();
  } catch (e) {
    next(e);
  }
}

const num = (v: unknown) => (v === undefined || v === "" ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined);
const bool = (v: unknown) => (v === undefined ? undefined : v === true || v === "true" || v === "1");

function searchFilters(q: Record<string, unknown>): SearchFilters {
  const sort = ["relevance", "rating", "eta", "price"].includes(String(q.sort_by)) ? (q.sort_by as SearchFilters["sort_by"]) : undefined;
  return {
    query: typeof q.query === "string" ? q.query.slice(0, 120) : typeof q.q === "string" ? q.q.slice(0, 120) : undefined,
    cuisine: typeof q.cuisine === "string" ? q.cuisine : undefined,
    veg_only: bool(q.veg_only ?? q.veg),
    max_price: num(q.max_price),
    min_rating: num(q.min_rating),
    max_eta_min: num(q.max_eta_min ?? q.max_eta),
    min_spice: num(q.min_spice),
    max_spice: num(q.max_spice),
    include_closed: bool(q.include_closed),
    sort_by: sort,
    limit: num(q.limit),
    dishes_per_restaurant: num(q.dishes_per_restaurant),
  };
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  // Auth is a bearer header, never a cookie, so allowing any origin is safe and lets browser MCP clients connect.
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id, WWW-Authenticate");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  });
  app.use(express.json({ limit: "200kb" }));

  const skip = () => !config.rateLimits;
  const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 50, standardHeaders: true, legacyHeaders: false, skip, message: { error: { code: "RATE_LIMITED", message: "Too many attempts, try again later" } } });
  const evalLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false, skip, message: { error: { code: "RATE_LIMITED", message: "Too many eval tokens requested" } } });
  const chatLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false, skip, message: { error: { code: "RATE_LIMITED", message: "Slow down a little" } } });

  app.get("/healthz", (_req, res) => {
    const cat = getCatalog();
    res.json({ ok: true, restaurants: cat.restaurants.size, dishes: cat.dishes.size, llm_configured: llmConfigured(), llm_model: llmConfigured() ? config.llm.model : null });
  });

  // ----- auth and profile (M1) -----
  app.post("/api/auth/signup", authLimiter, wrap(async (req, res) => {
    const { user, token } = await signup(req.body);
    res.status(201).json({ token, user: publicUser(user) });
  }));
  app.post("/api/auth/login", authLimiter, wrap(async (req, res) => {
    const { user, token } = await login(req.body);
    res.json({ token, user: publicUser(user) });
  }));
  app.post("/api/auth/logout", requireAuth, wrap(async (req: Authed, res) => {
    await revokeToken(req.token);
    res.json({ ok: true });
  }));
  app.get("/api/me", requireAuth, wrap((req: Authed, res) => res.json({ user: publicUser(req.user) })));
  app.put("/api/me", requireAuth, wrap(async (req: Authed, res) => res.json({ user: publicUser(await updateProfile(req.user.id, req.body)) })));

  // ----- contract for automated tests -----
  app.post("/api/eval/token", evalLimiter, wrap(async (req, res) => {
    const { token } = await createEvalUser(req.body);
    res.json({ token });
  }));

  // ----- commerce API (M2) -----
  app.get("/api/meta", (_req, res) => {
    const cat = getCatalog();
    res.json({ cities: cat.cities, cuisines: cat.cuisines, diets: ["veg", "jain", "eggetarian", "nonveg"], allergens: ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"], high_value_threshold: config.highValueThreshold });
  });
  app.get("/api/restaurants", requireAuth, wrap((req: Authed, res) => res.json(searchRestaurants(req.user, searchFilters(req.query)))));
  app.get("/api/restaurants/:id/menu", requireAuth, wrap((req: Authed, res) => {
    const q = req.query as Record<string, unknown>;
    res.json(getMenu(req.user, req.params.id as string, { query: typeof q.query === "string" ? q.query : undefined, max_price: num(q.max_price), veg_only: bool(q.veg_only), min_spice: num(q.min_spice), max_spice: num(q.max_spice), only_orderable: bool(q.only_orderable) }));
  }));

  app.get("/api/cart", requireAuth, wrap(async (req: Authed, res) => res.json({ cart: await getCart(req.user) })));
  app.post("/api/cart/items", requireAuth, wrap(async (req: Authed, res) => {
    const b = req.body ?? {};
    res.json({ cart: await addToCart(req.user, b.dish_id, { quantity: b.quantity === undefined ? undefined : Number(b.quantity), mode: b.mode === "set" ? "set" : "add", replace_cart: b.replace_cart === true }) });
  }));
  app.delete("/api/cart/items/:dishId", requireAuth, wrap(async (req: Authed, res) => res.json({ cart: await removeFromCart(req.user, req.params.dishId as string) })));
  app.delete("/api/cart", requireAuth, wrap(async (req: Authed, res) => res.json({ cart: await clearCart(req.user) })));

  app.post("/api/orders/preview", requireAuth, wrap(async (req: Authed, res) => res.json(await previewOrder(req.user, { max_total: num(req.body?.max_total) }))));
  app.post("/api/orders", requireAuth, wrap(async (req: Authed, res) => res.status(201).json({ order: await placeOrder(req.user, req.body?.confirmation_id, { reconfirmed_total: num(req.body?.reconfirmed_total) }) })));
  app.get("/api/orders", requireAuth, wrap(async (req: Authed, res) => res.json({ orders: await listOrders(req.user, num(req.query.limit) ?? 10), usuals: await usuals(req.user) })));
  app.get("/api/orders/:id", requireAuth, wrap(async (req: Authed, res) => res.json({ order: await trackOrder(req.user, req.params.id as string) })));
  app.post("/api/orders/:id/cancel", requireAuth, wrap(async (req: Authed, res) => res.json({ order: await cancelOrder(req.user, req.params.id as string) })));

  // Live tracking (G3): one SSE stream per order, pushed on every status change until the order ends.
  app.get("/api/orders/:id/events", requireAuth, wrap(async (req: Authed, res) => {
    let order = await trackOrder(req.user, req.params.id as string);
    sseHead(res);
    const send = () => res.write(`event: status\ndata: ${JSON.stringify({ order })}\n\n`);
    send();
    let last = order.status;
    const done = () => last === "DELIVERED" || last === "CANCELLED";
    if (done()) return res.end();
    const iv = setInterval(async () => {
      try {
        order = await trackOrder(req.user, order.order_id);
        if (order.status !== last) {
          last = order.status;
          send();
        } else res.write(": ping\n\n");
        if (done()) {
          clearInterval(iv);
          res.end();
        }
      } catch {
        clearInterval(iv);
        res.end();
      }
    }, Math.max(500, Math.min(config.simTickMs, 2000)));
    req.on("close", () => clearInterval(iv));
  }));

  // ----- Genie (M4) -----
  app.post("/api/chat", requireAuth, chatLimiter, wrap(async (req: Authed, res) => {
    const message = typeof req.body?.message === "string" ? req.body.message : "";
    const wantsJson = req.query.stream === "0" || req.body?.stream === false;
    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) ac.abort();
    });
    if (wantsJson) {
      // Non-streaming variant for scripts: collects the same events into one JSON response.
      const events: any[] = [];
      const stats = await runTurn(req.user.id, { message, conversation_id: req.body?.conversation_id }, (e) => events.push(e), ac.signal);
      const reply = events.filter((e) => e.type === "text").map((e) => e.delta).join("");
      return res.json({ reply, stats, events: events.filter((e) => e.type !== "text") });
    }
    let started = false;
    try {
      await runTurn(req.user.id, { message, conversation_id: req.body?.conversation_id }, (e) => {
        if (!started) {
          sseHead(res);
          started = true;
        }
        res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      }, ac.signal);
    } catch (e) {
      if (!started) throw e;
      res.write(`event: error\ndata: ${JSON.stringify({ type: "error", message: e instanceof AppError ? e.message : "Something went wrong" })}\n\n`);
    }
    res.end();
  }));
  app.get("/api/chat/:id", requireAuth, wrap(async (req: Authed, res) => res.json(await getConversation(req.user.id, req.params.id as string))));

  // Time-of-day starters for the chat box (bonus), plus "your usual" when there is history.
  app.get("/api/suggestions", requireAuth, wrap(async (req: Authed, res) => {
    const meal = mealPeriod();
    const byMeal: Record<string, string[]> = {
      breakfast: ["Idli sambar for breakfast", "Masala dosa, not too spicy", "A healthy breakfast under ₹250"],
      lunch: ["A light lunch under ₹300", "Veg thali for lunch", "Biryani that arrives in 40 minutes"],
      "evening snack": ["Evening chaat under ₹200", "Pav bhaji and something sweet", "A quick snack in 30 minutes"],
      dinner: ["Something spicy under ₹300 in 30 minutes", "Chicken biryani for two", "North Indian dinner under ₹400"],
      "late night": ["A dessert under ₹150", "Something quick and filling", "Late night biryani"],
    };
    const u = await usuals(req.user);
    const usual = u.usual_dishes.find((d) => d.can_order);
    res.json({ meal, suggestions: [...(usual ? [`My usual from ${usual.restaurant_name}`] : []), ...(byMeal[meal] ?? byMeal.dinner)] });
  }));

  // ----- MCP (M3) -----
  app.post("/mcp", wrap(handleMcpPost));
  app.get("/mcp", handleMcpOther);
  app.delete("/mcp", handleMcpOther);

  // ----- web app -----
  const webDir = path.resolve(config.webDir);
  if (fs.existsSync(path.join(webDir, "index.html"))) {
    app.use(express.static(webDir, { maxAge: "1h", index: "index.html" }));
    app.get(/^\/(?!api\/|mcp|healthz).*/, (_req, res) => res.sendFile(path.join(webDir, "index.html")));
  } else if (process.env.VERCEL) {
    // On Vercel the web app is served by the CDN from public/, but "/" still reaches this function.
    app.get("/", (_req, res) => res.redirect(302, "/index.html"));
  } else {
    app.get("/", (_req, res) => res.type("text/plain").send("Twiggy Genie API is running. Build the web app with `npm run build`. MCP endpoint: POST /mcp"));
  }

  app.use("/api", (_req, res) => res.status(404).json({ error: { code: "NOT_FOUND", message: "No such endpoint" } }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return res.end();
    if (err instanceof AppError) return res.status(err.status).json({ error: err.toJSON() });
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: { code: "BAD_JSON", message: "Request body is not valid JSON" } });
    if (err?.type === "entity.too.large") return res.status(413).json({ error: { code: "TOO_LARGE", message: "Request body is too large" } });
    console.error("[http]", err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Unexpected server error" } });
  });

  return app;
}

function sseHead(res: Response) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
}
