/**
 * Entry point. Two ways to run:
 *  - `npm start` / Docker: a long-lived server that listens on PORT and runs the order simulator.
 *  - Vercel: `server.js` re-exports the compiled app and the platform serves it. No listen(), no
 *    background timer (order status is derived from the timeline on every read anyway).
 */
import express from "express";
import { llmConfigured } from "./agent/llm.js";
import { bootstrap } from "./bootstrap.js";
import { config } from "./config.js";
import { closeDb } from "./db/index.js";
import { createApp } from "./http/app.js";
import { startSimulator, stopSimulator } from "./services/orders.js";

const onVercel = Boolean(process.env.VERCEL);

if (onVercel && !config.databaseUrl) {
  // Vercel's file system is temporary, so the embedded database would lose every user and order.
  throw new Error("DATABASE_URL is required on Vercel. Add a Postgres database (for example Neon) in the project's environment variables.");
}

// Opened once per instance; every request waits for it, so a cold start just takes a moment longer.
const ready = bootstrap().then(({ db, seed, catalog }) => {
  console.log(`[twiggy] database: ${db.kind}; catalogue: ${catalog.restaurants.size} restaurants, ${catalog.dishes.size} dishes${seed.seeded ? " (seeded now)" : ""}`);
  console.log(`[twiggy] Genie LLM: ${llmConfigured() ? `${config.llm.model} via ${config.llm.baseUrl}` : "not configured (set LLM_API_KEY and LLM_MODEL)"}`);
});
// Requests report a failed startup themselves; this only keeps Node from crashing on it first.
ready.catch(() => {});

const app = express();
app.disable("x-powered-by");
app.use((_req, res, next) => {
  ready.then(
    () => next(),
    (e) => {
      console.error("[twiggy] startup failed", e);
      res.status(503).json({ error: { code: "STARTING_FAILED", message: "The server could not reach its database" } });
    },
  );
});
app.use(createApp());

export default app;

if (!onVercel) {
  ready
    .then(() => {
      startSimulator();
      const server = app.listen(config.port, () => {
        console.log(`[twiggy] listening on http://localhost:${config.port}  (MCP: POST /mcp, eval token: POST /api/eval/token)`);
      });
      const shutdown = async () => {
        stopSimulator();
        server.close();
        await closeDb().catch(() => {});
        process.exit(0);
      };
      process.on("SIGTERM", shutdown);
      process.on("SIGINT", shutdown);
    })
    .catch((e) => {
      console.error("[twiggy] startup failed", e);
      process.exit(1);
    });
}
