/**
 * Small, predictable text matching for search queries. No embeddings: the catalogue
 * is 3,000 dishes with regular names, and deterministic matching is easy to test.
 */
const STOPWORDS = new Set([
  'a', 'an', 'the', 'some', 'something', 'anything', 'me', 'my', 'i', 'want', 'get', 'order', 'please', 'for', 'with', 'and',
  'or', 'of', 'to', 'from', 'in', 'at', 'on', 'food', 'dish', 'dishes', 'meal', 'item', 'items', 'good', 'nice', 'best', 'tasty',
  'great', 'yummy', 'light', 'heavy', 'quick', 'fast', 'cheap', 'under', 'below', 'near', 'nearby', 'restaurant', 'place',
  'breakfast', 'lunch', 'dinner', 'snack', 'snacks', 'today', 'tonight', 'now', 'two', 'one', 'three', 'four', 'people', 'person',
  'veg', 'vegetarian', 'veggie', 'nonveg', 'jain', 'eggetarian', 'spicy', 'mild', 'hot', 'free', 'allergy', 'allergic', 'rs', 'inr',
  'minutes', 'mins', 'min', 'office', 'party', 'kuch', 'khana', 'mujhe', 'chahiye', 'acha', 'accha',
  'am', 'is', 'are', 'be', 'it', 'its', 'this', 'that', 'need', 'like', 'would', 'love', 'can', 'could', 'you', 'your', 'they',
  'them', 'their', 'whatever', 'recommend', 'recommended', 'arrive', 'arrives', 'arriving', 'deliver', 'delivered', 'delivery',
  'within', 'than', 'less', 'more', 'very', 'really', 'bit', 'little', 'also', 'just', 'only', 'make', 'swap',
]);

const SYNONYMS: Record<string, string> = {
  sweet: 'dessert', sweets: 'dessert', mithai: 'dessert', desert: 'dessert',
  shrimp: 'prawn', noodle: 'noodles', chineese: 'chinese', biriyani: 'biryani', briyani: 'biryani',
  dosai: 'dosa', idly: 'idli', chai: 'tea',
};

function singular(t: string): string {
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((t) => SYNONYMS[t] ?? t)
    .map(singular);
}

/** Query tokens worth matching. Negated phrases ("no peanuts", "without dairy", "gluten-free") are dropped. */
export function queryTokens(query: string | undefined): string[] {
  if (!query) return [];
  const cleaned = query
    .toLowerCase()
    .replace(/\b(no|not|without|except|avoid|minus)\s+[a-z_-]+/g, ' ')
    .replace(/\b[a-z_]+[\s-]free\b/g, ' ')
    // Prices and times are filters, not names: "under 300", "₹250", "30 minutes".
    .replace(/(under|below|within|less than|upto|up to|max|₹|rs\.?|inr)\s*\d+/g, ' ')
    .replace(/\d+\s*(rs|rupees|₹|mins?|minutes|hrs?)\b/g, ' ');
  return [...new Set(tokenize(cleaned).filter((t) => !STOPWORDS.has(t)))];
}

function tokenMatches(q: string, h: string): boolean {
  if (/^\d+$/.test(q)) return q === h;
  return h === q || (q.length >= 3 && h.startsWith(q)) || (h.length >= 4 && q.startsWith(h));
}

/** How many query tokens appear in the haystack tokens. */
export function countMatches(qTokens: string[], hayTokens: string[]): number {
  let n = 0;
  for (const q of qTokens) if (hayTokens.some((h) => tokenMatches(q, h))) n++;
  return n;
}
