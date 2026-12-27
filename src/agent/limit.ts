/**
 * Reads a spending limit for the whole order out of what the user typed ("under 300",
 * "budget ₹500", "300 se kam"). Genie keeps it for the conversation and passes it to every
 * preview_order itself, so a model that forgets the limit on a later turn ("make it two")
 * still cannot get an over-limit order previewed, let alone placed.
 *
 * Per-dish phrasings ("under 300 each") are not a limit on the order and are ignored here.
 * Only explicit words change the limit: a bare "yes" is never read as permission to go over it.
 */
export type SpendLimit = { kind: "set"; amount: number } | { kind: "clear" };

const CURRENCY = String.raw`(?:rs\.?|inr|₹)`;
const AMOUNT = String.raw`(\d[\d,]*)(?![\d,])`;
// Numbers that are about time, distance, ratings or people, not money.
const NOT_MONEY = String.raw`(?!\s*(?:min|mins|minutes?|km|kms|hours?|hrs?|%|stars?|rating|people|persons?|pax)\b)`;

const BEFORE = new RegExp(
  String.raw`\b(?:under|below|less than|within|up ?to|max(?:imum)?(?: of)?|at most|not more than|no more than|not over|budget(?: of| is)?|spend(?:ing)?(?: limit)?(?: of)?)\s*${CURRENCY}?\s*${AMOUNT}${NOT_MONEY}`,
  "gi",
);
const AFTER = new RegExp(String.raw`${CURRENCY}?\s*${AMOUNT}\s*(?:rs\.?|rupees|inr|₹)?\s*(?:budget|max|or less|or under|se kam|ke andar|ke under|tak)\b`, "gi");
const PER_ITEM = /^\s*(?:rs\.?|rupees|₹)?\s*(?:each|per (?:dish|item|plate|person|head)|a (?:dish|plate)|apiece)\b/i;
const CLEAR =
  /\b(?:no (?:budget|limit|price limit|spending limit)|any (?:price|budget)|(?:price|budget|cost) (?:doesn'?t|does not|won'?t) matter|(?:remove|drop|forget|ignore|lift|raise|increase) (?:the |my |that )?(?:budget|limit|price limit|spending limit)|go(?:ing)? over (?:the |my |that )?(?:budget|limit)|(?:fine|ok|okay|happy) (?:to|with) (?:go(?:ing)? over|pay(?:ing)? more|spend(?:ing)? more)|over (?:the |my )?(?:budget|limit) is (?:fine|ok|okay)|budget koi nahi)\b/i;
// "544 is fine", "₹600 is ok": the user accepts a new total in plain words.
const ACCEPT = new RegExp(String.raw`${CURRENCY}?\s*${AMOUNT}\s*(?:rs\.?|rupees|₹)?\s*(?:is|are|works|sounds)\s*(?:fine|ok|okay|good|alright)\b`, "gi");

const MIN = 50;
const MAX = 100_000;

export function parseSpendLimit(text: string): SpendLimit | null {
  const t = (text ?? "").normalize("NFKC");
  if (CLEAR.test(t)) return { kind: "clear" };
  let found: number | null = null;
  for (const re of [BEFORE, AFTER, ACCEPT]) {
    re.lastIndex = 0;
    for (const m of t.matchAll(re)) {
      if (PER_ITEM.test(t.slice(m.index! + m[0].length))) continue;
      const n = Number(m[1].replace(/,/g, ""));
      if (Number.isFinite(n) && n >= MIN && n <= MAX) found = found == null ? n : Math.min(found, n);
    }
  }
  return found == null ? null : { kind: "set", amount: found };
}
