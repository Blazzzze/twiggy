/** Re-imports data/restaurants.json and data/dishes.json into the database (upsert). */
import { bootstrap } from "../src/bootstrap.js";
import { closeDb } from "../src/db/index.js";

const { seed, db } = await bootstrap({ forceSeed: true });
console.log(`Seeded ${seed.restaurants} restaurants and ${seed.dishes} dishes into ${db.kind}.`);
await closeDb();
