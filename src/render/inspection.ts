import { normToLatLon, type DemGrid } from '../data/dem.ts';
import type { SimulationFieldSnapshot } from '../sim/bathtub.ts';

export type UnitSystem = 'metric' | 'imperial';

export interface InspectionPoint {
  normX: number;
  normY: number;
  gridX: number;
  gridY: number;
  kmX: number;
  kmY: number;
  lat: number;
  lon: number;
  elevationM: number;
  waterSurfaceM: number;
  depthM: number;
  wetState: 0 | 1 | 2;
  inIntertidalZone: boolean;
  flowSpeedMs: number;
  flowDirDeg: number | null;
  flowCardinal: string | null;
}

export function formatElev(meters: number, units: UnitSystem, signed = true): string {
  const val = units === 'imperial' ? meters * 3.28084 : meters;
  const suffix = units === 'imperial' ? 'ft' : 'm';
  const sign = signed && val >= 0 ? '+' : '';
  return `${sign}${val.toFixed(units === 'imperial' ? 1 : 2)} ${suffix}`;
}

export function formatDepth(meters: number, units: UnitSystem): string {
  const val = Math.max(0, units === 'imperial' ? meters * 3.28084 : meters);
  const suffix = units === 'imperial' ? 'ft' : 'm';
  return `${val.toFixed(units === 'imperial' ? 1 : 2)} ${suffix}`;
}

export function formatSpeed(ms: number, units: UnitSystem): string {
  if (units === 'imperial') {
    return `${(ms * 1.94384).toFixed(2)} kt`;
  }
  return `${ms.toFixed(2)} m/s`;
}

function compassDirection(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

export function sampleInspectionPoint(
  dem: DemGrid,
  snapshot: SimulationFieldSnapshot | null,
  normX: number,
  normY: number,
  minCycleTideM: number,
  maxCycleTideM: number
): InspectionPoint {
  const clampedX = Math.max(0, Math.min(1, normX));
  const clampedY = Math.max(0, Math.min(1, normY));
  const gx = Math.min(dem.width - 1, Math.max(0, Math.round(clampedX * (dem.width - 1))));
  const gy = Math.min(dem.height - 1, Math.max(0, Math.round(clampedY * (dem.height - 1))));
  const idx = gy * dem.width + gx;

  const elevationM = dem.elevation[idx];
  const waterSurfaceM = snapshot ? snapshot.waterSurface[idx] : Math.max(0, elevationM);
  const depthM = snapshot ? Math.max(0, snapshot.depth[idx]) : 0;
  const wetState = (snapshot ? snapshot.wetMask[idx] : 0) as 0 | 1 | 2;
  const inIntertidalZone = elevationM >= minCycleTideM - 0.1 && elevationM <= maxCycleTideM + 0.1;

  let flowSpeedMs = 0;
  let flowDirDeg: number | null = null;
  let flowCardinal: string | null = null;

  if (snapshot && snapshot.velocityU && snapshot.velocityV && depthM > 0.02) {
    const u = snapshot.velocityU[idx];
    const v = snapshot.velocityV[idx];
    flowSpeedMs = Math.hypot(u, v);
    if (flowSpeedMs > 0.015) {
      const deg = ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;
      flowDirDeg = deg;
      flowCardinal = compassDirection(deg);
    }
  }

  const { lat, lon } = normToLatLon(clampedX, clampedY, dem.geoBounds);

  return {
    normX: clampedX,
    normY: clampedY,
    gridX: gx,
    gridY: gy,
    kmX: (gx * dem.cellSizeM) / 1000,
    kmY: (gy * dem.cellSizeM) / 1000,
    lat,
    lon,
    elevationM,
    waterSurfaceM,
    depthM,
    wetState,
    inIntertidalZone,
    flowSpeedMs,
    flowDirDeg,
    flowCardinal,
  };
}
