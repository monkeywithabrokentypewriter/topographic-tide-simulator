/**
 * Keyless global city & coastal place geocoding via Open-Meteo Geocoding API
 * with automatic Nominatim fallback for comma-qualified or specialized queries.
 */

export interface PlaceSearchResult {
  id: string;
  name: string;
  subtitle: string;
  lat: number;
  lon: number;
  population?: number;
  /** Recommended initial map zoom level */
  zoom: number;
}

export const INITIAL_METRO_VIEW = {
  label: 'New York City Metro',
  lat: 40.685,
  lon: -74.01,
  spanKm: 44,
  zoom: 11,
  moon1BaseAmplitudeM: 1.35,
} as const;

interface OpenMeteoPlace {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  country_code?: string;
  admin1?: string;
  population?: number;
}

interface NominatimPlace {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  name?: string;
}

const US_STATE_ABBR: Record<string, string> = {
  al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california',
  co: 'colorado', ct: 'connecticut', de: 'delaware', dc: 'district of columbia',
  fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois',
  in: 'indiana', ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana',
  me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota',
  ms: 'mississippi', mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada',
  nh: 'new hampshire', nj: 'new jersey', nm: 'new mexico', ny: 'new york',
  nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma',
  or: 'oregon', pa: 'pennsylvania', ri: 'rhode island', sc: 'south carolina',
  sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont',
  va: 'virginia', wa: 'washington', wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming',
};

function expandQualifier(q: string): string {
  const lower = q.trim().toLowerCase();
  return US_STATE_ABBR[lower] ?? lower;
}

function zoomForPopulation(pop?: number): number {
  if (!pop) return 11;
  if (pop > 2_000_000) return 11;
  if (pop > 250_000) return 11;
  if (pop > 50_000) return 12;
  return 12;
}

export async function searchCities(
  rawQuery: string,
  signal?: AbortSignal
): Promise<PlaceSearchResult[]> {
  const trimmed = rawQuery.trim();
  if (trimmed.length < 2) return [];

  // Split optional "City, State/Country" qualifier for cleaner Open-Meteo matching
  const parts = trimmed.split(',').map((p) => p.trim()).filter(Boolean);
  const cityPart = parts[0] ?? trimmed;
  const qualifier = parts.length > 1 ? expandQualifier(parts.slice(1).join(' ')) : '';

  const openMeteoBase = import.meta.env.DEV
    ? '/api/open-meteo'
    : 'https://geocoding-api.open-meteo.com';
  const nominatimBase = import.meta.env.DEV
    ? '/api/nominatim'
    : 'https://nominatim.openstreetmap.org';

  try {
    const omUrl = `${openMeteoBase}/v1/search?name=${encodeURIComponent(
      cityPart
    )}&count=10&language=en&format=json`;
    const resp = await fetch(omUrl, { signal });
    if (resp.ok) {
      const json = (await resp.json()) as { results?: OpenMeteoPlace[] };
      let list = json.results ?? [];

      if (qualifier && list.length > 0) {
        const filtered = list.filter((p) => {
          const hay = `${p.admin1 ?? ''} ${p.country ?? ''} ${p.country_code ?? ''}`.toLowerCase();
          return hay.includes(qualifier);
        });
        if (filtered.length > 0) list = filtered;
      }

      if (list.length > 0) {
        return list.slice(0, 6).map((p) => {
          const subParts = [p.admin1, p.country].filter(Boolean);
          return {
            id: `om-${p.id}`,
            name: p.name,
            subtitle: subParts.join(', '),
            lat: p.latitude,
            lon: p.longitude,
            population: p.population,
            zoom: zoomForPopulation(p.population),
          };
        });
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  // Fallback to Nominatim for compound place names or landmarks
  try {
    const nomUrl = `${nominatimBase}/search?format=json&limit=5&q=${encodeURIComponent(
      trimmed
    )}`;
    const resp = await fetch(nomUrl, { signal });
    if (resp.ok) {
      const data = (await resp.json()) as NominatimPlace[];
      return data.map((item) => {
        const chunks = item.display_name.split(',').map((c) => c.trim());
        const name = item.name || chunks[0] || trimmed;
        const subtitle = chunks.slice(1, 3).join(', ');
        return {
          id: `nom-${item.place_id}`,
          name,
          subtitle,
          lat: parseFloat(item.lat),
          lon: parseFloat(item.lon),
          zoom: 11,
        };
      });
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  return [];
}
