export interface OceanBoundaryMask {
  south: boolean;
  north: boolean;
  west: boolean;
  east: boolean;
}

export interface DemGeoBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  /** Precomputed Web Mercator Y bounds (EPSG:3857) for 1:1 street map alignment */
  minMercY: number;
  maxMercY: number;
}

export type DemSourceKind = 'terrarium' | 'fallback';

export interface DemGrid {
  id: string;
  name: string;
  subtitle: string;
  width: number;
  height: number;
  /** Physical horizontal cell spacing in meters */
  cellSizeM: number;
  /** Elevation in meters relative to Mean Sea Level (MSL = 0), row-major [y * width + x], y=0 south -> y=height-1 north */
  elevation: Float32Array;
  minElev: number;
  maxElev: number;
  /** Which domain edges connect directly to the open ocean */
  openEdges: OceanBoundaryMask;
  /** True when at least one outer edge connects to sea-level ocean/tidal water */
  hasCoastline: boolean;
  /** Reference open-ocean cell (normalized [0,1]) for comparing lag */
  oceanRefNorm: { x: number; y: number };
  /** Reference inner-harbor/bay cell (normalized [0,1]) for measuring hydrodynamic lag */
  innerProbeNorm: { x: number; y: number };
  /** Elevation source provenance */
  source: DemSourceKind;
  /** Geographic lat/lon & Mercator bounding box */
  geoBounds: DemGeoBounds;
}

/** Convert latitude (degrees) to Web Mercator Y (radians, increasing northward) */
export function latToMercY(latDeg: number): number {
  const rad = (Math.max(-85.0511, Math.min(85.0511, latDeg)) * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

/** Convert Web Mercator Y (radians) back to latitude (degrees) */
export function mercYToLat(mercY: number): number {
  return ((2 * Math.atan(Math.exp(mercY)) - Math.PI / 2) * 180) / Math.PI;
}

/** Convert geographic (lat, lon) into normalized [0,1] DEM coordinates matching EPSG:3857 */
export function latLonToNorm(
  lat: number,
  lon: number,
  bounds: DemGeoBounds
): { normX: number; normY: number } {
  const normX = (lon - bounds.minLon) / Math.max(1e-9, bounds.maxLon - bounds.minLon);
  const my = latToMercY(lat);
  const normY = (my - bounds.minMercY) / Math.max(1e-9, bounds.maxMercY - bounds.minMercY);
  return { normX, normY };
}

/** Convert normalized [0,1] DEM coordinates back to geographic (lat, lon) */
export function normToLatLon(
  normX: number,
  normY: number,
  bounds: DemGeoBounds
): { lat: number; lon: number } {
  const lon = bounds.minLon + normX * (bounds.maxLon - bounds.minLon);
  const my = bounds.minMercY + normY * (bounds.maxMercY - bounds.minMercY);
  const lat = mercYToLat(my);
  return { lat, lon };
}
