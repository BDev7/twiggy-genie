/**
 * Diet and allergen rules. Pure functions, no I/O, so they are easy to unit test
 * and they are the single source of truth: search, menu, add_to_cart, preview and
 * place_order all call checkDish(). The prompt never has to "remember" a rule.
 */
export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

/** Allergens present in the dataset. Anything else is matched against the dish name. */
export const KNOWN_ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;
export type KnownAllergen = (typeof KNOWN_ALLERGENS)[number];

export type VegType = 'veg' | 'egg' | 'nonveg';

export interface DishFacts {
  id: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
}

export interface DietProfile {
  diet: Diet;
  allergens: string[];
}

export interface Violation {
  kind: 'diet' | 'allergen';
  message: string;
  allergen?: string;
}

const SYNONYMS: Record<string, string[]> = {
  peanut: ['peanut'], peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'],
  nut: ['peanut', 'tree_nut'], nuts: ['peanut', 'tree_nut'],
  tree_nut: ['tree_nut'], tree_nuts: ['tree_nut'], treenut: ['tree_nut'], treenuts: ['tree_nut'],
  cashew: ['tree_nut'], cashews: ['tree_nut'], almond: ['tree_nut'], almonds: ['tree_nut'],
  pistachio: ['tree_nut'], walnut: ['tree_nut'], walnuts: ['tree_nut'],
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], paneer: ['dairy'], cheese: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'],
  soy: ['soy'], soya: ['soy'], soybean: ['soy'],
  egg: ['egg'], eggs: ['egg'],
  shellfish: ['shellfish'], prawn: ['shellfish'], prawns: ['shellfish'], shrimp: ['shellfish'],
  crab: ['shellfish'], lobster: ['shellfish'],
};

/**
 * "Peanuts", "tree nuts", "Milk" -> canonical ids. Unknown allergens are kept
 * (lowercased) and enforced by dish-name matching rather than silently dropped.
 */
export function normalizeAllergens(input: readonly string[] | undefined | null): string[] {
  const out = new Set<string>();
  for (const raw of input ?? []) {
    const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!key) continue;
    const mapped = SYNONYMS[key];
    if (mapped) mapped.forEach((a) => out.add(a));
    else out.add(key);
  }
  return [...out].sort();
}

export function normalizeDiet(input: string | undefined | null): Diet {
  const v = String(input ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (v === 'veg' || v === 'vegetarian' || v === 'pureveg') return 'veg';
  if (v === 'jain') return 'jain';
  if (v === 'eggetarian' || v === 'egg' || v === 'ovovegetarian') return 'eggetarian';
  if (v === 'nonveg' || v === 'nonvegetarian' || v === 'any' || v === 'omnivore') return 'nonveg';
  throw new Error(`Unknown diet "${input}". Use one of: ${DIETS.join(', ')}`);
}

export function dietViolation(dish: DishFacts, diet: Diet): Violation | null {
  switch (diet) {
    case 'nonveg':
      return null;
    case 'eggetarian':
      return dish.vegType === 'nonveg'
        ? { kind: 'diet', message: `${dish.name} is non-vegetarian; your diet is eggetarian.` }
        : null;
    case 'veg':
      return dish.vegType !== 'veg'
        ? { kind: 'diet', message: `${dish.name} contains ${dish.vegType === 'egg' ? 'egg' : 'meat or fish'}; your diet is vegetarian.` }
        : null;
    case 'jain':
      if (dish.vegType !== 'veg') return { kind: 'diet', message: `${dish.name} is not vegetarian, so it is not Jain.` };
      return dish.jainFriendly ? null : { kind: 'diet', message: `${dish.name} is not Jain-friendly.` };
  }
}

/** Allergens of this dish that the user must avoid. Egg dishes always count as containing egg. */
export function allergenConflicts(dish: DishFacts, avoid: readonly string[]): string[] {
  if (avoid.length === 0) return [];
  const dishAllergens = new Set(dish.allergens.map((a) => a.toLowerCase()));
  if (dish.vegType === 'egg') dishAllergens.add('egg');
  const name = dish.name.toLowerCase();
  const hits: string[] = [];
  for (const a of avoid) {
    if (dishAllergens.has(a)) hits.push(a);
    else if (!(KNOWN_ALLERGENS as readonly string[]).includes(a) && name.includes(a.replace(/_/g, ' '))) hits.push(a);
  }
  return hits;
}

export function checkDish(dish: DishFacts, profile: DietProfile, extraAllergens: readonly string[] = []): Violation[] {
  const violations: Violation[] = [];
  const diet = dietViolation(dish, profile.diet);
  if (diet) violations.push(diet);
  const avoid = normalizeAllergens([...profile.allergens, ...extraAllergens]);
  for (const a of allergenConflicts(dish, avoid)) {
    violations.push({ kind: 'allergen', allergen: a, message: `${dish.name} contains ${a.replace(/_/g, ' ')}, which you avoid.` });
  }
  return violations;
}

export function isDishAllowed(dish: DishFacts, profile: DietProfile, extraAllergens: readonly string[] = []): boolean {
  return checkDish(dish, profile, extraAllergens).length === 0;
}
