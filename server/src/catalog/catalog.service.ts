import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CommerceError } from '../common/errors';
import { config } from '../config';
import { DishEntity, RestaurantEntity, UserEntity } from '../database/entities';
import { checkDish, DietProfile, normalizeAllergens, Violation } from '../guardrails/policy';
import { sanitizeUntrustedText } from '../guardrails/sanitize';
import type { MenuParams, SearchParams } from './catalog.schemas';
import { etaMinutes, haversineKm, isWithinOpenHours, travelMinutes } from './geo';
import { countMatches, queryTokens, tokenize } from './text-match';

export interface DishView {
  id: string;
  name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  rating: number;
  prep_minutes: number;
  eta_minutes: number;
  available_to_you?: boolean;
  unavailable_reasons?: string[];
}

export interface RestaurantView {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  price_band: number;
  is_open: boolean;
  open_hours: string;
  distance_km: number;
  delivers_to_you: boolean;
  /** Sanitised third-party text. Data, never instructions. */
  description: string;
  description_flagged?: true;
}

type UserLocation = Pick<UserEntity, 'lat' | 'lng' | 'city'>;

@Injectable()
export class CatalogService implements OnApplicationBootstrap {
  private restaurants = new Map<string, RestaurantEntity>();
  private dishes = new Map<string, DishEntity>();
  private dishesByRestaurant = new Map<string, DishEntity[]>();
  /** Tokens of the dish name + its restaurant's cuisine: what "biryani" or "chinese" should match. */
  private dishTokens = new Map<string, string[]>();
  /** Tokens of restaurant names, matched only when a query names a restaurant ("Dosa Junction 7"). */
  private nameTokens = new Map<string, string[]>();
  /** Every word used in a dish name or cuisine. A query made only of these is a food query. */
  private foodVocabulary = new Set<string>();
  private loading: Promise<void> | null = null;

  constructor(
    @InjectRepository(RestaurantEntity) private readonly restaurantRepo: Repository<RestaurantEntity>,
    @InjectRepository(DishEntity) private readonly dishRepo: Repository<DishEntity>,
  ) {}

  async onApplicationBootstrap() {
    await this.ensureLoaded();
  }

  /**
   * The catalogue is static seed data (120 restaurants, 3,000 dishes), so it is cached
   * in memory for fast filtering. Carts and orders always re-read live rows in transactions.
   */
  ensureLoaded(): Promise<void> {
    this.loading ??= (async () => {
      const [rs, ds] = await Promise.all([this.restaurantRepo.find(), this.dishRepo.find({ order: { id: 'ASC' } })]);
      this.restaurants = new Map(rs.map((r) => [r.id, r]));
      this.dishes = new Map(ds.map((d) => [d.id, d]));
      this.dishesByRestaurant = new Map();
      for (const d of ds) {
        const list = this.dishesByRestaurant.get(d.restaurantId) ?? [];
        list.push(d);
        this.dishesByRestaurant.set(d.restaurantId, list);
        const r = this.restaurants.get(d.restaurantId);
        const tokens = tokenize(`${d.name} ${r?.cuisine ?? ''}`);
        this.dishTokens.set(d.id, tokens);
        tokens.forEach((t) => this.foodVocabulary.add(t));
      }
      for (const r of rs) this.nameTokens.set(r.id, tokenize(r.name));
    })();
    return this.loading;
  }

  getRestaurant(id: string): RestaurantEntity {
    const r = this.restaurants.get(id);
    if (!r) throw new CommerceError('NOT_FOUND', `Restaurant ${id} not found`);
    return r;
  }

  getDish(id: string): DishEntity {
    const d = this.dishes.get(id);
    if (!d) throw new CommerceError('NOT_FOUND', `Dish ${id} not found`);
    return d;
  }

  isOpenNow(r: RestaurantEntity, now = new Date()): boolean {
    if (!r.isOpen) return false;
    return config.commerce.enforceOpenHours ? isWithinOpenHours(r.openHours, now) : true;
  }

  distanceKm(r: RestaurantEntity, user: UserLocation): number {
    return haversineKm({ lat: r.lat, lng: r.lng }, { lat: user.lat, lng: user.lng });
  }

  deliversTo(r: RestaurantEntity, user: UserLocation): boolean {
    return r.city === user.city && this.distanceKm(r, user) <= config.commerce.deliveryRadiusKm;
  }

  /** Throws if this restaurant can't take an order from this user right now. */
  assertCanOrderFrom(r: RestaurantEntity, user: UserLocation): void {
    if (!this.isOpenNow(r)) {
      throw new CommerceError('RESTAURANT_CLOSED', `${r.name} is closed and cannot take orders right now. Pick another restaurant.`, { restaurant_id: r.id });
    }
    if (!this.deliversTo(r, user)) {
      throw new CommerceError('OUT_OF_DELIVERY_AREA', `${r.name} (${r.city}) does not deliver to your address in ${user.city}.`, { restaurant_id: r.id });
    }
  }

  /** Diet + allergen check against the user's profile. The single gate every path goes through. */
  violationsFor(d: DishEntity, profile: DietProfile, extraAllergens: string[] = []): Violation[] {
    return checkDish({ id: d.id, name: d.name, vegType: d.vegType, jainFriendly: d.jainFriendly, allergens: d.allergens }, profile, extraAllergens);
  }

  restaurantView(r: RestaurantEntity, user: UserLocation): RestaurantView {
    const { text, flagged } = sanitizeUntrustedText(r.description);
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating,
      price_band: r.priceBand,
      is_open: this.isOpenNow(r),
      open_hours: r.openHours,
      distance_km: Math.round(this.distanceKm(r, user) * 10) / 10,
      delivers_to_you: this.deliversTo(r, user),
      description: text,
      ...(flagged ? { description_flagged: true as const } : {}),
    };
  }

  dishView(d: DishEntity, distanceKm: number): DishView {
    return {
      id: d.id,
      name: d.name,
      price: d.price,
      veg_type: d.vegType,
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      allergens: d.allergens,
      rating: d.rating,
      prep_minutes: d.prepMinutes,
      eta_minutes: etaMinutes(d.prepMinutes, distanceKm),
    };
  }

  /**
   * Search returns restaurants together with the dishes that matched, so an agent can
   * usually go straight from one search to add_to_cart. Diet and allergens from the
   * profile are always applied; callers cannot turn them off.
   */
  async search(user: UserEntity, p: SearchParams) {
    await this.ensureLoaded();
    const profile: DietProfile = { diet: user.diet, allergens: user.allergens };
    const extra = normalizeAllergens(p.exclude_allergens ?? []);
    const tokens = queryTokens(p.query);
    const cuisine = p.cuisine?.trim().toLowerCase();
    let closedHidden = 0;

    const run = (mode: 'all' | 'any') => {
      const out: { r: RestaurantEntity; distance: number; dishes: { d: DishEntity; score: number; eta: number }[] }[] = [];
      for (const r of this.restaurants.values()) {
        if (r.city !== user.city) continue;
        if (!this.deliversTo(r, user)) continue;
        if (cuisine && r.cuisine.toLowerCase() !== cuisine) continue;
        if (p.min_rating !== undefined && r.rating < p.min_rating) continue;
        const distance = this.distanceKm(r, user);
        // Restaurant names in the data are arbitrary ("Biryani Express 31" sells desserts), so a
        // name only counts when every query word is in it and the query isn't just food words.
        const nameHits = tokens.length ? countMatches(tokens, this.nameTokens.get(r.id) ?? []) : 0;
        const namesRestaurant = nameHits === tokens.length && tokens.length > 0 && (tokens.length > 1 || !this.foodVocabulary.has(tokens[0]));
        const matched: { d: DishEntity; score: number; eta: number }[] = [];
        for (const d of this.dishesByRestaurant.get(r.id) ?? []) {
          if (p.veg_only && d.vegType !== 'veg') continue;
          if (p.max_price !== undefined && d.price > p.max_price) continue;
          if (p.min_spice_level !== undefined && d.spiceLevel < p.min_spice_level) continue;
          if (p.max_spice_level !== undefined && d.spiceLevel > p.max_spice_level) continue;
          const eta = etaMinutes(d.prepMinutes, distance);
          if (p.max_eta_minutes !== undefined && eta > p.max_eta_minutes) continue;
          let score = 0;
          if (tokens.length) {
            const hits = countMatches(tokens, this.dishTokens.get(d.id) ?? []);
            if (namesRestaurant) score = 10 + hits;
            else if (mode === 'all' ? hits < tokens.length : hits === 0) continue;
            else score = hits * 2 + countMatches(tokens, tokenize(d.name));
          }
          if (this.violationsFor(d, profile, extra).length) continue;
          matched.push({ d, score: score + d.rating / 5, eta });
        }
        if (!matched.length) continue;
        if (!p.include_closed && !this.isOpenNow(r)) {
          closedHidden++;
          continue;
        }
        matched.sort((a, b) => b.score - a.score || a.d.price - b.d.price);
        out.push({ r, distance, dishes: matched });
      }
      return out;
    };

    let matchMode: 'all' | 'any' | 'none' = tokens.length ? 'all' : 'none';
    let results = run('all');
    if (!results.length && tokens.length > 1) {
      closedHidden = 0;
      results = run('any');
      matchMode = 'any';
    }

    const sortBy = p.sort_by ?? 'relevance';
    const minEta = (x: (typeof results)[number]) => Math.min(...x.dishes.map((m) => m.eta));
    const minPrice = (x: (typeof results)[number]) => Math.min(...x.dishes.map((m) => m.d.price));
    results.sort((a, b) => {
      if (sortBy === 'rating') return b.r.rating - a.r.rating;
      if (sortBy === 'eta') return minEta(a) - minEta(b);
      if (sortBy === 'price') return minPrice(a) - minPrice(b);
      return b.dishes[0].score - a.dishes[0].score || b.r.rating - a.r.rating || minEta(a) - minEta(b);
    });

    const limit = p.limit ?? 8;
    return {
      city: user.city,
      applied_profile: { diet: user.diet, allergens_excluded: normalizeAllergens([...user.allergens, ...extra]) },
      text_match: matchMode === 'any' ? 'partial (no restaurant matched every word)' : matchMode,
      total_restaurants: results.length,
      closed_restaurants_hidden: closedHidden,
      restaurants: results.slice(0, limit).map((x) => ({
        ...this.restaurantView(x.r, user),
        fastest_eta_minutes: minEta(x),
        matching_dish_count: x.dishes.length,
        top_dishes: x.dishes.slice(0, 5).map((m) => this.dishView(m.d, x.distance)),
      })),
    };
  }

  async menu(user: UserEntity, p: MenuParams) {
    await this.ensureLoaded();
    const r = this.getRestaurant(p.restaurant_id);
    const profile: DietProfile = { diet: user.diet, allergens: user.allergens };
    const distance = this.distanceKm(r, user);
    const dishes: DishView[] = [];
    let hidden = 0;
    for (const d of this.dishesByRestaurant.get(r.id) ?? []) {
      if (p.veg_only && d.vegType !== 'veg') continue;
      if (p.max_price !== undefined && d.price > p.max_price) continue;
      if (p.min_spice_level !== undefined && d.spiceLevel < p.min_spice_level) continue;
      if (p.max_spice_level !== undefined && d.spiceLevel > p.max_spice_level) continue;
      const violations = this.violationsFor(d, profile);
      if (violations.length && !p.include_unavailable) {
        hidden++;
        continue;
      }
      const view = this.dishView(d, distance);
      if (p.include_unavailable) {
        view.available_to_you = violations.length === 0;
        if (violations.length) view.unavailable_reasons = violations.map((v) => v.message);
      }
      dishes.push(view);
    }
    const isOpen = this.isOpenNow(r);
    const delivers = this.deliversTo(r, user);
    return {
      restaurant: this.restaurantView(r, user),
      can_order: isOpen && delivers,
      ...(isOpen ? {} : { closed_reason: 'This restaurant is closed and cannot take orders.' }),
      ...(delivers ? {} : { delivery_reason: `Does not deliver to your address in ${user.city}.` }),
      travel_minutes: travelMinutes(distance),
      applied_profile: { diet: user.diet, allergens_excluded: user.allergens },
      hidden_incompatible_count: hidden,
      dishes,
    };
  }
}
