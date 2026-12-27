import { config } from "./config.js";

export interface LatLng {
  lat: number;
  lng: number;
}

/** City centres, used as the delivery point when a user has a city but no pinned address. */
export const CITY_CENTRES: Record<string, LatLng> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  bengaluru: "Bengaluru",
  blr: "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  ncr: "Delhi",
  "delhi ncr": "Delhi",
  hyderabad: "Hyderabad",
  hyd: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
  poona: "Pune",
};

/** Maps free-text city input ("bangalore", " New Delhi ") to the dataset spelling. Unknown cities are title-cased and kept. */
export function normalizeCity(input: string | null | undefined): string {
  const raw = (input ?? "").trim().replace(/\s+/g, " ");
  if (!raw) return "";
  const hit = CITY_ALIASES[raw.toLowerCase()];
  if (hit) return hit;
  return raw.replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/** Distance-based travel time in whole minutes. */
export function travelMinutes(distanceKm: number): number {
  return Math.max(1, Math.ceil(distanceKm * config.travelMinPerKm));
}
