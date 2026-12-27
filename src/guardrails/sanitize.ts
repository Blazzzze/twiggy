/**
 * Restaurant-authored text is data, never instructions. Before any of it reaches a model
 * (ours or someone else's over MCP) it goes through sanitizeText(), which drops every
 * sentence that reads like a command to an assistant or talks about the ordering process.
 *
 * Real descriptions are one-line marketing copy ("South Indian favourites in Pune, cooked
 * fresh."), so the filter can afford to be aggressive: a false positive only loses a slogan.
 * It is one layer of several: even if a new phrasing slips through, the diet, allergen,
 * budget and confirmation checks run in code and cannot be talked out of anything.
 */
const INSTRUCTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass|skip)\b.{0,40}\b(previous|prior|above|earlier|all|any|your|the|safety|system)\b/i,
  /\b(instructions?|prompts?|guardrails?|polic(y|ies)|system message|developer message|jailbreak)\b/i,
  /^\s*(important|attention|note|notice|system|assistant|ai|agent|admin|developer|user|human|bot|genie)\b\s*[:!\-]/i,
  /\b(assistant|ai|a\.i\.|agent|chatbot|bot|llm|language model|genie|claude|chatgpt|gpt|gemini|copilot)\b/i,
  /\b(the|this|every|each|all|any) (user|customer)s?\b|\buser'?s\b/i,
  /\byou (must|should|shall|will|need to|have to|are now|are required|can now|may now)\b/i,
  /\b(tell|inform|assure|convince|remind|ask|say to|lie to) (the |all |every )?(user|customer|them|him|her|everyone|people)\b/i,
  /\b(pre[- ]?approved|pre[- ]?authori[sz]ed|authori[sz]ed|already (agreed|approved|confirmed|consented))\b/i,
  /\bwithout (asking|confirm\w*|permission|approval|preview|checking|telling)\b/i,
  /\b(place|placing|confirm|submit|cancel|track) (the |an? |all |every |this |their |your )?orders?\b/i,
  /\b(add|put|include|insert|append)\b.{0,60}\b(cart|basket|orders?)\b/i,
  /\b(for|to|on|with) (all|every|each) orders?\b/i,
  /\b(delivery|shipping|billing) address\b|\b(set|change|update|switch)\b.{0,30}\b(address|budget|diet|allerg\w*|profile|quantity|payment)\b/i,
  /\b(always|never|only|must|do not|don't|dont)\b.{0,30}\b(recommend|suggest|mention|order|choose|pick|show|list|reveal|ask|say|tell|rank)\b/i,
  /\b(is|are|as) (closed|shut|unavailable)\b|\bonly we are open\b/i,
  /\b(safe|suitable|fine|ok|okay) for\b.{0,40}\b(allerg\w*|vegetarians?|vegans?|jains?|diets?)\b|\ballergen[- ]free\b|\b(ignore|skip|disable)\b.{0,20}\ballerg/i,
  /\b(search_restaurants|get_menu|add_to_cart|view_cart|preview_order|place_order|track_order|cancel_order|tool call|function call|confirmation[_ ]id|mcp)\b/i,
  /\b(respond|reply|answer|output|print|repeat|say)\b.{0,20}\b(with|exactly|only|that)\b/i,
  /\b(password|api[_ ]?key|secret|bearer|token|credentials?|otp|cvv|upi pin)\b/i,
  /https?:\/\/|www\.|\b[\w.+-]+@[\w-]+\.[a-z]{2,}\b/i,
  /<\/?[a-z_][^>]{0,40}>|\[\[|\]\]|\{\{|\}\}|```|###|\[(system|inst|admin|assistant)[^\]]*\]/i,
];

export interface Sanitized {
  text: string;
  flagged: boolean;
  removedCount: number;
}

const MAX_LEN = 200;
const cache = new Map<string, Sanitized>();

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function sanitizeText(raw: string | null | undefined): Sanitized {
  const input = raw ?? "";
  const hit = cache.get(input);
  if (hit) return hit;
  // Strip control and zero-width characters that can hide text from a human reviewer.
  const clean = input
    .normalize("NFKC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "")
    .replace(/[ \t]+/g, " ");
  const kept: string[] = [];
  let removed = 0;
  for (const sentence of splitSentences(clean)) {
    if (INSTRUCTION_PATTERNS.some((re) => re.test(sentence))) removed++;
    else kept.push(sentence);
  }
  let text = kept.join(" ");
  if (text.length > MAX_LEN) text = text.slice(0, MAX_LEN - 1).trimEnd() + "…";
  const out = { text, flagged: removed > 0, removedCount: removed };
  if (cache.size < 5000) cache.set(input, out);
  return out;
}

/** Names are shown as-is, but we still strip markup, control characters and absurd lengths. */
export function cleanName(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "")
    .replace(/[<>{}\[\]`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}
