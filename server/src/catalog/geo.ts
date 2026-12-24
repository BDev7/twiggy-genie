import { config } from '../config';

export interface LatLng {
  lat: number;
  lng: number;
}

/** Centroid of each city's restaurants in the dataset; used when a user picks no locality. */
export const CITY_CENTRES: Record<string, LatLng> = {
  Bengaluru: { lat: 12.968, lng: 77.5871 },
  Mumbai: { lat: 19.059, lng: 72.8782 },
  Delhi: { lat: 28.6225, lng: 77.2146 },
  Hyderabad: { lat: 17.3892, lng: 78.4804 },
  Chennai: { lat: 13.0689, lng: 80.2747 },
  Pune: { lat: 18.5116, lng: 73.8745 },
};

export const CITIES = Object.keys(CITY_CENTRES);

/** A few real neighbourhoods per city so ETAs differ between users. */
export const LOCALITIES: Record<string, Record<string, LatLng>> = {
  Bengaluru: {
    'City centre': CITY_CENTRES.Bengaluru,
    Koramangala: { lat: 12.9352, lng: 77.6245 },
    Indiranagar: { lat: 12.9784, lng: 77.6408 },
    Jayanagar: { lat: 12.925, lng: 77.5938 },
    Hebbal: { lat: 13.0358, lng: 77.597 },
  },
  Mumbai: {
    'City centre': CITY_CENTRES.Mumbai,
    Bandra: { lat: 19.0596, lng: 72.8295 },
    Andheri: { lat: 19.1136, lng: 72.8697 },
    'Lower Parel': { lat: 18.998, lng: 72.8302 },
    Powai: { lat: 19.1176, lng: 72.906 },
  },
  Delhi: {
    'City centre': CITY_CENTRES.Delhi,
    'Connaught Place': { lat: 28.6315, lng: 77.2167 },
    'Hauz Khas': { lat: 28.5494, lng: 77.2001 },
    'Karol Bagh': { lat: 28.6519, lng: 77.1909 },
    'Lajpat Nagar': { lat: 28.5677, lng: 77.2433 },
  },
  Hyderabad: {
    'City centre': CITY_CENTRES.Hyderabad,
    'Banjara Hills': { lat: 17.4156, lng: 78.4347 },
    'HITEC City': { lat: 17.4435, lng: 78.3772 },
    Secunderabad: { lat: 17.4399, lng: 78.4983 },
    Charminar: { lat: 17.3616, lng: 78.4747 },
  },
  Chennai: {
    'City centre': CITY_CENTRES.Chennai,
    'T. Nagar': { lat: 13.0418, lng: 80.2341 },
    Adyar: { lat: 13.0012, lng: 80.2565 },
    'Anna Nagar': { lat: 13.085, lng: 80.2101 },
    Mylapore: { lat: 13.0368, lng: 80.2676 },
  },
  Pune: {
    'City centre': CITY_CENTRES.Pune,
    'Koregaon Park': { lat: 18.5362, lng: 73.893 },
    Kothrud: { lat: 18.5074, lng: 73.8077 },
    'Viman Nagar': { lat: 18.5679, lng: 73.9143 },
    Shivajinagar: { lat: 18.5308, lng: 73.8475 },
  },
};

/** Case-insensitive city lookup: "bangalore" and "bengaluru" both work. */
export function normalizeCity(input: string | undefined | null): string {
  const v = String(input ?? '').trim().toLowerCase();
  const aliases: Record<string, string> = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', madras: 'Chennai' };
  if (aliases[v]) return aliases[v];
  const hit = CITIES.find((c) => c.toLowerCase() === v);
  if (!hit) throw new Error(`Unknown city "${input}". Twiggy delivers in: ${CITIES.join(', ')}`);
  return hit;
}

export function resolveLocation(city: string, locality?: string | null): LatLng {
  const byCity = LOCALITIES[city];
  if (locality && byCity) {
    const key = Object.keys(byCity).find((k) => k.toLowerCase() === locality.trim().toLowerCase());
    if (key) return byCity[key];
  }
  return CITY_CENTRES[city];
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Travel = straight-line distance at an average city speed, plus a pickup/handover buffer. */
export function travelMinutes(distanceKm: number): number {
  const { travelSpeedKmph, pickupBufferMinutes } = config.commerce;
  return Math.ceil((distanceKm / travelSpeedKmph) * 60) + pickupBufferMinutes;
}

/** The ETA rule from the brief: prep time + distance-based travel. */
export function etaMinutes(prepMinutes: number, distanceKm: number): number {
  return prepMinutes + travelMinutes(distanceKm);
}

/** "10:00-23:00" or overnight "18:00-02:00", evaluated in IST. */
export function isWithinOpenHours(openHours: string, now = new Date()): boolean {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(openHours.trim());
  if (!m) return true;
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const open = Number(m[1]) * 60 + Number(m[2]);
  const close = Number(m[3]) * 60 + Number(m[4]);
  return open <= close ? minutes >= open && minutes < close : minutes >= open || minutes < close;
}
