import { readFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { DishEntity, RestaurantEntity } from './entities';

interface RawRestaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
interface RawDish {
  id: string; restaurant_id: string; name: string; veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

export const DATA_DIR = process.env.DATA_DIR ?? join(__dirname, '..', '..', 'data');

/**
 * Idempotent upsert of the dataset. Runs on every boot, so the catalogue always
 * matches the files in /data and ids (R001, D0001) stay exactly as given.
 */
export async function seedCatalog(ds: DataSource): Promise<{ restaurants: number; dishes: number }> {
  const restaurants: RawRestaurant[] = JSON.parse(readFileSync(join(DATA_DIR, 'restaurants.json'), 'utf8'));
  const dishes: RawDish[] = JSON.parse(readFileSync(join(DATA_DIR, 'dishes.json'), 'utf8'));

  await ds.transaction(async (m) => {
    const rRepo = m.getRepository(RestaurantEntity);
    const dRepo = m.getRepository(DishEntity);
    await rRepo.upsert(
      restaurants.map((r) => ({
        id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
        lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
      })),
      ['id'],
    );
    for (let i = 0; i < dishes.length; i += 500) {
      await dRepo.upsert(
        dishes.slice(i, i + 500).map((d) => ({
          id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly,
          spiceLevel: d.spice_level, allergens: d.allergens, price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
        })),
        ['id'],
      );
    }
  });
  return { restaurants: restaurants.length, dishes: dishes.length };
}
