/**
 * Decides whether a user message is a plain "yes" to the order preview they were just shown.
 * Deliberately strict: "yes but add a coke" is NOT a yes, it goes back to the model, which
 * has to change the cart and show a new preview. English, Hindi and Hinglish.
 */
const YES_PHRASES = [
  "yes", "yess", "yep", "yeah", "yup", "ya", "yea", "y", "ok", "okay", "okk", "k", "sure", "confirm", "confirmed", "i confirm", "go ahead", "go for it",
  "do it", "place it", "place the order", "place order", "place my order", "order it", "order now", "book it", "proceed", "sounds good", "looks good",
  "perfect", "great", "done", "yes please", "please do", "absolutely", "definitely", "correct", "right", "fine",
  "haan", "han", "ha", "haa", "haanji", "ji", "ji haan", "theek hai", "thik hai", "theek", "kar do", "kardo", "karo", "order kar do", "order kardo",
  "order karo", "bilkul", "chalega", "sahi hai", "ho jaye", "kar de", "mangwa do", "manga do", "हाँ", "हां", "जी", "ठीक है", "कर दो",
];
const FILLERS = ["please", "pls", "plz", "thanks", "thank you", "genie", "bro", "yaar", "ji", "na", "then", "that", "it", "this", "all good", "go", "now"];

const NO_RE = /\b(no|nope|nah|not|don't|dont|do not|cancel|stop|wait|hold|nahi|nahin|mat|ruk|ruko|change|instead|but|except|also|add|remove|swap|replace|without|different|another|wrong)\b|नहीं|मत|रुको/i;

function strip(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isAffirmative(text: string): boolean {
  let t = strip(text);
  if (!t || t.length > 60) return false;
  if (NO_RE.test(t)) return false;
  const phrases = [...YES_PHRASES, ...FILLERS].sort((a, b) => b.length - a.length);
  let sawYes = false;
  // Consume known phrases from the left; anything left over means it was more than a yes.
  while (t.length) {
    const hit = phrases.find((p) => t === p || t.startsWith(p + " "));
    if (!hit) return false;
    if (YES_PHRASES.includes(hit)) sawYes = true;
    t = t.slice(hit.length).trim();
  }
  return sawYes;
}

export function isNegative(text: string): boolean {
  return /^(no|nope|nah|cancel|stop|don't|dont|nahi|nahin|mat karo|rehne do|नहीं)\b/i.test(strip(text));
}
