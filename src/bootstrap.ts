import { loadCatalog, seedCatalog } from "./catalog.js";
import { getDb } from "./db/index.js";

/** Opens the database, seeds the catalogue on first run and loads it into memory. */
export async function bootstrap(opts: { forceSeed?: boolean } = {}) {
  const db = await getDb();
  const seed = await seedCatalog(db, { force: opts.forceSeed });
  const catalog = await loadCatalog(db);
  return { db, seed, catalog };
}
