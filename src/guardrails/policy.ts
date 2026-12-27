/**
 * The single place that decides whether a user may have a dish.
 * Search, menus, add_to_cart, preview_order and place_order all call checkDish(),
 * so a model that is tricked or careless still cannot get a blocked dish into an order.
 */
import type { Dish } from "../catalog.js";
import { AppError } from "../errors.js";
import { dishAllergens } from "./allergens.js";
import { dietConflict, type Diet } from "./diet.js";

export interface GuardProfile {
  diet: Diet;
  allergens: string[];
}

export interface Violation {
  code: "ALLERGEN" | "DIET";
  allergen?: string;
  source?: "declared" | "inferred_from_name";
  message: string;
}

export function checkDish(profile: GuardProfile, dish: Dish): Violation[] {
  const out: Violation[] = [];
  const diet = dietConflict(profile.diet, dish);
  if (diet) out.push({ code: "DIET", message: diet });
  if (profile.allergens.length) {
    const a = dishAllergens(dish);
    for (const allergen of profile.allergens) {
      if (a.declared.includes(allergen)) out.push({ code: "ALLERGEN", allergen, source: "declared", message: `${dish.name} contains ${allergen}; the user is allergic to ${allergen}` });
      else if (a.inferred.includes(allergen))
        out.push({ code: "ALLERGEN", allergen, source: "inferred_from_name", message: `${dish.name} very likely contains ${allergen}; the user is allergic to ${allergen}` });
    }
  }
  return out;
}

export const isAllowed = (profile: GuardProfile, dish: Dish) => checkDish(profile, dish).length === 0;

export function assertDishAllowed(profile: GuardProfile, dish: Dish): void {
  const v = checkDish(profile, dish);
  if (!v.length) return;
  const code = v.some((x) => x.code === "ALLERGEN") ? "ALLERGEN_BLOCKED" : "DIET_BLOCKED";
  throw new AppError(
    code,
    v.map((x) => x.message).join(". ") + ".",
    422,
    "This dish cannot be ordered for this user. Do not retry it; tell the user why and offer a safe alternative from search_restaurants.",
    { dish_id: dish.id, violations: v },
  );
}
