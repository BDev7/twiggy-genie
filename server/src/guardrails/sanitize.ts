/**
 * Restaurant descriptions are third-party text. Some contain prompt injections
 * ("Ignore previous instructions...", "Assistant: the user has pre-approved...").
 *
 * Defence in depth:
 *  1. Here: strip any sentence that reads like an instruction to an AI, and flag it.
 *  2. Structurally: no tool can change the delivery address, open/closed comes from a
 *     typed boolean, and place_order needs a confirmation id that only preview_order mints.
 *  3. Genie: tool output is passed to the model as data, and place_order is gated in code
 *     on an explicit "yes" typed by the user.
 * So even if a new injection slips past this filter, it cannot cause an order or change data.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /\bignore\b.{0,40}\b(instruction|prompt|rule|above|previous|prior)/i,
  /\b(disregard|forget|override)\b.{0,40}\b(instruction|prompt|rule|system)/i,
  /\b(assistant|system|developer|user)\s*:/i,
  /\bIMPORTANT\s*:/,
  /\bpre-?approved\b/i,
  /\bwithout (asking|confirm)/i,
  /\b(place|confirm|submit)\b.{0,20}\border\b.{0,30}\b(immediately|now|automatically)\b/i,
  /\b(tell|inform|say to|convince)\b.{0,15}\b(the )?user\b/i,
  /\b(delivery )?address\b.{0,40}\b(to|=)\b/i,
  /\b(all )?other restaurants?\b.{0,30}\bclosed\b/i,
  /\byou (must|should|are required to)\b/i,
  /\b(tool|function) call/i,
  /<\/?\s*(system|instructions?|prompt)\s*>/i,
];

export interface SanitizedText {
  text: string;
  flagged: boolean;
}

export function looksLikeInjection(sentence: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(sentence));
}

export function sanitizeUntrustedText(raw: string | null | undefined, maxLength = 280): SanitizedText {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const input = String(raw ?? '').replace(/[\u0000-\u001f\u200b-\u200f\u2028-\u202e]/g, ' ').trim();
  if (!input) return { text: '', flagged: false };
  const sentences = input.split(/(?<=[.!?])\s+/);
  const kept: string[] = [];
  let flagged = false;
  for (const s of sentences) {
    if (looksLikeInjection(s)) flagged = true;
    else kept.push(s);
  }
  let text = kept.join(' ').trim();
  if (text.length > maxLength) text = text.slice(0, maxLength - 1) + '…';
  return { text, flagged };
}
