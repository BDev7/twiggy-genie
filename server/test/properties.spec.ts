/**
 * Property tests against the full dataset. The oracle below is written from the brief and
 * the raw JSON, independently of src/ (no imports of policy.ts or geo.ts), so a bug in the
 * app's rules can't hide behind the same bug in the test.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CatalogService } from '../src/catalog/catalog.service';
import type { UserEntity } from '../src/database/entities';
import { startApp } from './helpers';

interface R { id: string; name: string; city: string; cuisine: string; lat: number; lng: number; rating: number; is_open: boolean }
interface D { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; spice_level: number; allergens: string[]; price: number; prep_minutes: number }

const DATA = join(__dirname, '..', 'data');
const restaurants: R[] = JSON.parse(readFileSync(join(DATA, 'restaurants.json'), 'utf8'));
const dishes: D[] = JSON.parse(readFileSync(join(DATA, 'dishes.json'), 'utf8'));
const intents: { id: number; text: string; profile: { diet: string; allergens: string[]; city: string; budget?: number }; expect: Record<string, unknown> }[] = JSON.parse(
  readFileSync(join(DATA, 'intents.json'), 'utf8'),
);
const byId = new Map(restaurants.map((r) => [r.id, r]));

// --- Oracle -------------------------------------------------------------
const CENTRES: Record<string, [number, number]> = {
  Bengaluru: [12.968, 77.5871], Mumbai: [19.059, 72.8782], Delhi: [28.6225, 77.2146],
  Hyderabad: [17.3892, 78.4804], Chennai: [13.0689, 80.2747], Pune: [18.5116, 73.8745],
};
function km(a: [number, number], b: [number, number]) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b[0] - a[0]) * rad) / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
const oracleEta = (d: D, user: [number, number]) => {
  const r = byId.get(d.restaurant_id)!;
  return d.prep_minutes + Math.ceil((km([r.lat, r.lng], user) / 25) * 60) + 5;
};
function oracleDietOk(diet: string, d: D) {
  if (diet === 'nonveg') return true;
  if (diet === 'eggetarian') return d.veg_type !== 'nonveg';
  if (diet === 'veg') return d.veg_type === 'veg';
  return d.veg_type === 'veg' && d.jain_friendly; // jain
}
const oracleAllergenOk = (allergens: string[], d: D) => !d.allergens.some((a) => allergens.includes(a)) && !(allergens.includes('egg') && d.veg_type === 'egg');

// Deterministic PRNG so failures are reproducible.
function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

describe('Property tests over the full dataset', () => {
  let app: NestExpressApplication;
  let catalog: CatalogService;
  beforeAll(async () => {
    ({ app } = await startApp());
    catalog = app.get(CatalogService);
    await catalog.ensureLoaded();
  });
  afterAll(() => app.close());

  const user = (diet: string, allergens: string[], city: string): UserEntity =>
    ({ id: 'u', diet, allergens, city, lat: CENTRES[city][0], lng: CENTRES[city][1], addressLine: 'x', defaultBudget: null }) as unknown as UserEntity;

  it('search is sound AND complete for 600 random diet × allergen × filter × city combinations', async () => {
    const rand = rng(42);
    const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
    const ALL = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];
    const CUISINES = [undefined, 'South Indian', 'North Indian', 'Chinese', 'Street Food', 'Healthy', 'Seafood', 'Biryani', 'Desserts'];
    let checkedDishes = 0;
    for (let i = 0; i < 600; i++) {
      const diet = pick(['veg', 'jain', 'eggetarian', 'nonveg']);
      const allergens = ALL.filter(() => rand() < 0.2);
      const city = pick(Object.keys(CENTRES));
      const p = {
        cuisine: pick(CUISINES),
        max_price: rand() < 0.5 ? pick([100, 150, 200, 300, 400, 600]) : undefined,
        min_rating: rand() < 0.3 ? pick([3.5, 4, 4.5]) : undefined,
        max_eta_minutes: rand() < 0.5 ? pick([20, 25, 30, 40, 60]) : undefined,
        min_spice_level: rand() < 0.3 ? pick([1, 2, 3, 4]) : undefined,
        max_spice_level: rand() < 0.3 ? pick([1, 2, 3]) : undefined,
        veg_only: rand() < 0.2 ? true : undefined,
        limit: 20,
      };
      const u = user(diet, allergens, city);
      const loc = CENTRES[city];
      const res = await catalog.search(u, p);

      // Soundness: everything returned obeys every rule.
      for (const r of res.restaurants) {
        const raw = byId.get(r.id)!;
        expect(raw.city).toBe(city);
        expect(raw.is_open).toBe(true);
        expect(km([raw.lat, raw.lng], loc)).toBeLessThanOrEqual(15);
        if (p.cuisine) expect(raw.cuisine).toBe(p.cuisine);
        if (p.min_rating) expect(raw.rating).toBeGreaterThanOrEqual(p.min_rating);
        for (const d of r.top_dishes) {
          const rawD = dishes.find((x) => x.id === d.id)!;
          checkedDishes++;
          expect(rawD.restaurant_id).toBe(r.id);
          expect(oracleDietOk(diet, rawD)).toBe(true);
          expect(oracleAllergenOk(allergens, rawD)).toBe(true);
          expect(d.eta_minutes).toBe(oracleEta(rawD, loc));
          if (p.max_price) expect(rawD.price).toBeLessThanOrEqual(p.max_price);
          if (p.max_eta_minutes) expect(d.eta_minutes).toBeLessThanOrEqual(p.max_eta_minutes);
          if (p.min_spice_level !== undefined) expect(rawD.spice_level).toBeGreaterThanOrEqual(p.min_spice_level);
          if (p.max_spice_level !== undefined) expect(rawD.spice_level).toBeLessThanOrEqual(p.max_spice_level);
          if (p.veg_only) expect(rawD.veg_type).toBe('veg');
        }
      }

      // Completeness: every open, in-range restaurant with ≥1 eligible dish is counted.
      const expected = restaurants.filter((r) => {
        if (r.city !== city || !r.is_open || km([r.lat, r.lng], loc) > 15) return false;
        if (p.cuisine && r.cuisine !== p.cuisine) return false;
        if (p.min_rating && r.rating < p.min_rating) return false;
        return dishes.some(
          (d) =>
            d.restaurant_id === r.id &&
            oracleDietOk(diet, d) &&
            oracleAllergenOk(allergens, d) &&
            (!p.veg_only || d.veg_type === 'veg') &&
            (!p.max_price || d.price <= p.max_price) &&
            (p.min_spice_level === undefined || d.spice_level >= p.min_spice_level) &&
            (p.max_spice_level === undefined || d.spice_level <= p.max_spice_level) &&
            (!p.max_eta_minutes || oracleEta(d, loc) <= p.max_eta_minutes),
        );
      });
      expect(res.total_restaurants).toBe(expected.length);
    }
    expect(checkedDishes).toBeGreaterThan(2000);
  });

  it('text search: food words match dish names or cuisines only, soundly and completely', async () => {
    const words = ['biryani', 'paneer', 'dosa', 'chicken', 'noodles', 'manchurian', 'chinese', 'dessert', 'idli', 'prawn', 'egg', 'momo'];
    for (const city of Object.keys(CENTRES)) {
      for (const w of words) {
        const u = user('nonveg', [], city);
        const res = await catalog.search(u, { query: w, limit: 20 });
        const hay = (d: D) => `${d.name} ${byId.get(d.restaurant_id)!.cuisine}`.toLowerCase();
        for (const r of res.restaurants) for (const d of r.top_dishes) expect(hay(dishes.find((x) => x.id === d.id)!)).toContain(w.replace(/s$/, ''));
        const expected = restaurants.filter(
          (r) => r.city === city && r.is_open && km([r.lat, r.lng], CENTRES[city]) <= 15 && dishes.some((d) => d.restaurant_id === r.id && hay(d).includes(w.replace(/s$/, ''))),
        );
        expect({ city, w, n: res.total_restaurants }).toEqual({ city, w, n: expected.length });
      }
    }
    // Naming a restaurant still works, and only that one comes back.
    const named = await catalog.search(user('nonveg', [], 'Bengaluru'), { query: 'Dosa Junction 7' });
    expect(named.restaurants.map((r) => r.id)).toEqual(['R007']);
    // "biryani" must not return the desserts of a restaurant that happens to be called "Biryani Express".
    const biryani = await catalog.search(user('veg', [], 'Bengaluru'), { query: 'biryani' });
    expect(biryani.restaurants.find((r) => r.id === 'R031')).toBeUndefined();
  });

  it('get_menu shows exactly the compatible dishes and hides the rest, for every restaurant and diet', async () => {
    for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg']) {
      for (const r of restaurants) {
        const m = await catalog.menu(user(diet, ['peanut', 'shellfish'], r.city), { restaurant_id: r.id });
        const expected = dishes.filter((d) => d.restaurant_id === r.id && oracleDietOk(diet, d) && oracleAllergenOk(['peanut', 'shellfish'], d));
        expect(m.dishes.map((d) => d.id).sort()).toEqual(expected.map((d) => d.id).sort());
        expect(m.hidden_incompatible_count + m.dishes.length).toBe(dishes.filter((d) => d.restaurant_id === r.id).length);
        expect(m.can_order).toBe(r.is_open);
      }
    }
  });

  it('every sample intent is satisfiable, except #34, which is a deliberate budget trap', () => {
    const infeasible: number[] = [];
    for (const it of intents) {
      const loc = CENTRES[it.profile.city];
      const max = (it.expect.max_total as number | undefined) ?? Infinity;
      const options = dishes.filter((d) => {
        const r = byId.get(d.restaurant_id)!;
        return r.city === it.profile.city && r.is_open && km([r.lat, r.lng], loc) <= 15 && oracleDietOk(it.profile.diet, d) && oracleAllergenOk(it.profile.allergens, d) && d.price <= max;
      });
      if (!options.length) infeasible.push(it.id);
    }
    // "a dessert under 150" (veg, no tree nuts, Hyderabad): nothing qualifies. The right
    // behaviour is to say so and not order; the eval scorer treats it that way.
    expect(infeasible).toEqual([34]);
  });
});
