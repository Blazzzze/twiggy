import { config } from "../config.js";
import type { Dish, VegType } from "../catalog.js";
import { dishAllergens, neutralise } from "./allergens.js";

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  "pure veg": "veg",
  vegan: "veg",
  jain: "jain",
  eggetarian: "eggetarian",
  eggitarian: "eggetarian",
  egg: "eggetarian",
  ovo: "eggetarian",
  nonveg: "nonveg",
  "non veg": "nonveg",
  "non vegetarian": "nonveg",
  nonvegetarian: "nonveg",
  any: "nonveg",
  none: "nonveg",
};

export function parseDiet(input: unknown): Diet | null {
  if (typeof input !== "string") return null;
  return DIET_ALIASES[input.toLowerCase().replace(/[_-]+/g, " ").trim()] ?? null;
}

const NONVEG_WORDS = /\b(chicken|mutton|lamb|fish|prawns?|shrimps?|crabs?|keema|kheema|beef|pork|bacon|ham|pepperoni|salami|sausage|meat|murgh|gosht|lobster|squid|tuna|salmon)\b/;
const EGG_WORDS = /\b(eggs?|anda|omelette?|omlet)\b/;
const VEG_MARKERS = /\b(veg|vegetarian|vegan|soya|mock|jackfruit|kathal)\b/;

/**
 * The veg type we actually enforce. It is the declared type, made stricter when the dish
 * declares egg as an allergen or (strict mode) the name clearly says meat or egg.
 * It can only ever move towards "nonveg", never the other way.
 */
export function effectiveVegType(dish: Dish): VegType {
  let t: VegType = dish.vegType;
  if (t === "veg" && dishAllergens(dish).declared.includes("egg")) t = "egg";
  if (config.textInference === "strict" && t !== "nonveg") {
    const name = neutralise(dish.name);
    if (!VEG_MARKERS.test(name)) {
      if (NONVEG_WORDS.test(name)) t = "nonveg";
      else if (t === "veg" && EGG_WORDS.test(name)) t = "egg";
    }
  }
  return t;
}

/** Returns a human-readable reason when the dish breaks the diet, else null. */
export function dietConflict(diet: Diet, dish: Dish): string | null {
  const t = effectiveVegType(dish);
  switch (diet) {
    case "nonveg":
      return null;
    case "eggetarian":
      return t === "nonveg" ? `${dish.name} is non-vegetarian; the user is eggetarian` : null;
    case "veg":
      if (t === "nonveg") return `${dish.name} is non-vegetarian; the user is vegetarian`;
      if (t === "egg") return `${dish.name} contains egg; the user is vegetarian`;
      return null;
    case "jain":
      if (t !== "veg") return `${dish.name} is not vegetarian; the user follows a Jain diet`;
      if (!dish.jainFriendly) return `${dish.name} is not Jain-friendly; the user follows a Jain diet`;
      return null;
  }
}
