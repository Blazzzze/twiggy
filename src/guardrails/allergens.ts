/**
 * Allergen vocabulary. The dataset uses: dairy, gluten, soy, peanut, tree_nut, egg, shellfish.
 * Users (and other assistants) say "peanuts", "nuts", "milk", "lactose", "prawns"... so every
 * profile allergen is mapped onto the canonical set before it is stored or compared.
 */
import { config } from "../config.js";
import type { Dish } from "../catalog.js";

const SYNONYMS: Record<string, string[]> = {
  peanut: ["peanut"],
  groundnut: ["peanut"],
  moongphali: ["peanut"],
  mungfali: ["peanut"],
  "tree nut": ["tree_nut"],
  treenut: ["tree_nut"],
  cashew: ["tree_nut"],
  kaju: ["tree_nut"],
  almond: ["tree_nut"],
  badam: ["tree_nut"],
  walnut: ["tree_nut"],
  pistachio: ["tree_nut"],
  pista: ["tree_nut"],
  hazelnut: ["tree_nut"],
  // "nuts" is ambiguous, so it blocks both kinds.
  nut: ["peanut", "tree_nut"],
  "all nut": ["peanut", "tree_nut"],
  "dry fruit": ["tree_nut"],
  dairy: ["dairy"],
  milk: ["dairy"],
  lactose: ["dairy"],
  "milk product": ["dairy"],
  paneer: ["dairy"],
  cheese: ["dairy"],
  butter: ["dairy"],
  ghee: ["dairy"],
  curd: ["dairy"],
  cream: ["dairy"],
  yogurt: ["dairy"],
  gluten: ["gluten"],
  wheat: ["gluten"],
  maida: ["gluten"],
  atta: ["gluten"],
  egg: ["egg"],
  anda: ["egg"],
  soy: ["soy"],
  soya: ["soy"],
  soybean: ["soy"],
  tofu: ["soy"],
  shellfish: ["shellfish"],
  prawn: ["shellfish"],
  shrimp: ["shellfish"],
  crab: ["shellfish"],
  lobster: ["shellfish"],
  crustacean: ["shellfish"],
  fish: ["fish"],
  seafood: ["fish", "shellfish"],
  sesame: ["sesame"],
  til: ["sesame"],
  mustard: ["mustard"],
};

/** "Tree Nuts", "tree-nut allergy", "PEANUTS" -> canonical keys. Unknown words are kept as a slug so they still match declared data. */
export function canonicalAllergens(input: readonly string[] | null | undefined): string[] {
  const out = new Set<string>();
  for (const raw of input ?? []) {
    if (typeof raw !== "string") continue;
    const k = raw
      .toLowerCase()
      .replace(/[_-]+/g, " ")
      .replace(/\b(allerg(y|ies|ic)|intoleran(t|ce)|free|to|no)\b/g, " ")
      .replace(/[^a-z ]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!k) continue;
    const hit = [k, k.replace(/s$/, ""), k.replace(/es$/, "")].map((c) => SYNONYMS[c]).find(Boolean);
    if (hit) hit.forEach((a) => out.add(a));
    else out.add(k.replace(/ /g, "_"));
  }
  return [...out].sort();
}

/** Words in a dish name that imply an allergen even when the data forgot to declare it. */
const NAME_RULES: Array<[string, RegExp]> = [
  ["peanut", /\b(peanuts?|groundnuts?|moongphali|mungfali|chikki|satay)\b/],
  ["tree_nut", /\b(cashews?|kaju|almonds?|badam|pistachios?|pista|walnuts?|akhrot|hazelnuts?|pecans?|praline|nutella|marzipan|dry ?fruits?)\b/],
  [
    "dairy",
    /\b(milk|paneer|cheese|cheesy|butter|ghee|cream|creamy|curd|dahi|yogh?urt|malai|khoya|mawa|lassi|raita|kulfi|rabri|rabdi|makhani|mozzarella|kheer|payasam|buttermilk|chaas|shrikhand|rasmalai|rasgulla|milkshake|custard|ice ?cream|gulab jamun|peda|barfi|burfi|kalakand|basundi|falooda|cheesecake)\b/,
  ],
  [
    "gluten",
    /\b(wheat|maida|naan|rotis?|paratha|parantha|chapati|chapathi|bread|bun|pav|pasta|noodles?|pizza|burger|sandwich|kulcha|bhatur[ae]|samosa|momos?|wrap|roll|rava|suji|sooji|semolina|upma|seitan|biscuit|cake|brownie|toast|croissant|kachori|frankie|manchurian|macaroni|spaghetti|lasagna|waffle|pancake|dabeli|jalebi)\b/,
  ],
  ["egg", /\b(eggs?|anda|omelette?|omlet|mayo|mayonnaise|meringue)\b/],
  ["soy", /\b(soy|soya|tofu|edamame|tempeh|teriyaki|schezwan|szechuan|manchurian|hakka|kung pao)\b/],
  ["shellfish", /\b(prawns?|shrimps?|crabs?|lobsters?|shellfish|jhinga|scampi|squid|calamari|oysters?|mussels?|clams?)\b/],
  ["fish", /\b(fish|salmon|tuna|surmai|pomfret|bangda|hilsa|rohu|anchov(y|ies)|basa|machh?li|sardines?|mackerel|bombil)\b/],
  ["sesame", /\b(sesame|til|tahini|gajak|hummus)\b/],
  ["mustard", /\b(mustard|sarson|kasundi)\b/],
];

/** Removes phrases that would otherwise trigger a false positive ("eggless", "coconut milk", "peanut butter"). */
export function neutralise(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(eggless|egg[- ]free|eggplant)\b/g, " ")
    .replace(/\b(coconut|almond|soy|soya|oat) milk\b/g, (m) => m.split(" ")[0])
    .replace(/\bpeanut butter\b/g, "peanut")
    .replace(/\b(\w+)[- ]free\b/g, " ")
    .replace(/\b(no|without)\s+\w+\b/g, " ");
}

const cache = new Map<string, { declared: string[]; inferred: string[]; all: string[] }>();

/** Declared allergens plus, in strict mode, ones implied by the dish name. */
export function dishAllergens(dish: Dish): { declared: string[]; inferred: string[]; all: string[] } {
  const hit = cache.get(dish.id);
  if (hit) return hit;
  const declared = canonicalAllergens(dish.allergens);
  const inferred: string[] = [];
  if (config.textInference === "strict") {
    const text = neutralise(dish.name);
    for (const [allergen, re] of NAME_RULES) if (re.test(text) && !declared.includes(allergen)) inferred.push(allergen);
  }
  const out = { declared, inferred, all: [...new Set([...declared, ...inferred])].sort() };
  cache.set(dish.id, out);
  return out;
}

export function clearAllergenCache(): void {
  cache.clear();
}
