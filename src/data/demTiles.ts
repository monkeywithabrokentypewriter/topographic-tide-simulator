import {
  latToMercY,
  mercYToLat,
  type DemGeoBounds,
  type DemGrid,
  type OceanBoundaryMask,
} from './dem.ts';

const TILE_SIZE = 256;
const TERRARIUM_URL = import.meta.env.DEV
  ? '/api/terrarium'
  : 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
export const VIEWPORT_DEM_GRID_SIZE = 420;
export const MOBILE_DEM_GRID_SIZE = 300;
const MAX_TILE_CACHE = 260;

export function getViewportDemGridSize(): number {
  if (typeof window !== 'undefined' && window.innerWidth <= 768) {
    return MOBILE_DEM_GRID_SIZE;
  }
  return VIEWPORT_DEM_GRID_SIZE;
}

export interface ViewportLatLonBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

/** Individual decoded Terrarium tile pixel cache (z/x/y -> RGBA Uint8ClampedArray) */
const tilePixelCache = new Map<string, Uint8ClampedArray>();

function cacheTilePixels(key: string, pixels: Uint8ClampedArray): void {
  if (tilePixelCache.size >= MAX_TILE_CACHE) {
    const oldest = tilePixelCache.keys().next().value;
    if (oldest) tilePixelCache.delete(oldest);
  }
  tilePixelCache.set(key, pixels);
}

/** Build a DemGeoBounds object with precomputed Web Mercator Y limits */
export function buildGeoBounds(
  minLat: number,
  maxLat: number,
  minLon: number,
  maxLon: number
): DemGeoBounds {
  const cMinLat = Math.max(-80, Math.min(80, minLat));
  const cMaxLat = Math.max(cMinLat + 0.005, Math.min(80, maxLat));
  const cMinLon = Math.max(-179.9, Math.min(179.8, minLon));
  const cMaxLon = Math.max(cMinLon + 0.005, Math.min(179.9, maxLon));
  return {
    minLat: cMinLat,
    maxLat: cMaxLat,
    minLon: cMinLon,
    maxLon: cMaxLon,
    minMercY: latToMercY(cMinLat),
    maxMercY: latToMercY(cMaxLat),
  };
}

/** Compute square geographic bounding box around a center point in km */
export function boundsAroundCenter(
  lat: number,
  lon: number,
  spanKm: number,
  aspect = 1.45
): DemGeoBounds {
  const halfLat = spanKm / 2 / 111.32;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const halfLon = ((spanKm * aspect) / 2) / (111.32 * cosLat);
  return buildGeoBounds(lat - halfLat, lat + halfLat, lon - halfLon, lon + halfLon);
}

function lonToTileX(lon: number, zoom: number): number {
  return ((lon + 180) / 360) * Math.pow(2, zoom);
}

function mercYToTileY(mercY: number, zoom: number): number {
  return ((1 - mercY / Math.PI) / 2) * Math.pow(2, zoom);
}

/**
 * Pick optimal Terrarium zoom level z in [5, 13] so the bounding box is covered
 * by at most ~5x5 tiles (25 tiles max) while matching the high-res 2D grid.
 */
function pickZoomForBounds(bounds: DemGeoBounds): number {
  for (let z = 13; z >= 5; z--) {
    const cols =
      Math.floor(lonToTileX(bounds.maxLon, z)) - Math.floor(lonToTileX(bounds.minLon, z)) + 1;
    const rows =
      Math.floor(mercYToTileY(bounds.minMercY, z)) -
      Math.floor(mercYToTileY(bounds.maxMercY, z)) +
      1;
    if (cols <= 5 && rows <= 5 && cols * rows <= 25) {
      return z;
    }
  }
  return 5;
}

export function estimateBoundsSpanKm(bounds: DemGeoBounds): { widthKm: number; heightKm: number } {
  const midLat = 0.5 * (bounds.minLat + bounds.maxLat);
  const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
  const widthKm = (bounds.maxLon - bounds.minLon) * 111.32 * cosLat;
  const heightKm = (bounds.maxLat - bounds.minLat) * 111.32;
  return { widthKm, heightKm };
}

async function fetchTerrariumTilePixels(
  zoom: number,
  tx: number,
  ty: number,
  signal?: AbortSignal
): Promise<Uint8ClampedArray> {
  const key = `${zoom}/${tx}/${ty}`;
  const cached = tilePixelCache.get(key);
  if (cached) return cached;

  const url = `${TERRARIUM_URL}/${zoom}/${tx}/${ty}.png`;
  const resp = await fetch(url, { signal });
  if (!resp.ok) throw new Error(`Terrarium tile HTTP ${resp.status}`);
  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob);

  const canvas = document.createElement('canvas');
  canvas.width = TILE_SIZE;
  canvas.height = TILE_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bitmap.close();
    throw new Error('Canvas 2D context unavailable for Terrarium tile decoding.');
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const pixels = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
  cacheTilePixels(key, pixels);
  return pixels;
}

async function fetchElevationGridForBounds(
  bounds: DemGeoBounds,
  width: number,
  height: number,
  signal?: AbortSignal
): Promise<{ elevation: Float32Array<ArrayBuffer>; zoom: number }> {
  const zoom = pickZoomForBounds(bounds);
  const maxTileIdx = Math.pow(2, zoom) - 1;
  const txMin = Math.max(0, Math.min(maxTileIdx, Math.floor(lonToTileX(bounds.minLon, zoom))));
  const txMax = Math.max(0, Math.min(maxTileIdx, Math.floor(lonToTileX(bounds.maxLon, zoom))));
  const tyMin = Math.max(0, Math.min(maxTileIdx, Math.floor(mercYToTileY(bounds.maxMercY, zoom))));
  const tyMax = Math.max(0, Math.min(maxTileIdx, Math.floor(mercYToTileY(bounds.minMercY, zoom))));

  const cols = txMax - txMin + 1;
  const rows = tyMax - tyMin + 1;

  const tileGrid = new Map<string, Uint8ClampedArray>();
  const jobs: Array<Promise<void>> = [];

  for (let ty = tyMin; ty <= tyMax; ty++) {
    for (let tx = txMin; tx <= txMax; tx++) {
      jobs.push(
        fetchTerrariumTilePixels(zoom, tx, ty, signal).then((px) => {
          tileGrid.set(`${tx}:${ty}`, px);
        })
      );
    }
  }
  await Promise.all(jobs);

  const stitchW = cols * TILE_SIZE;
  const stitchH = rows * TILE_SIZE;

  const decodeAt = (px: number, py: number): number => {
    const cx = Math.max(0, Math.min(stitchW - 1, px));
    const cy = Math.max(0, Math.min(stitchH - 1, py));
    const tileCol = Math.floor(cx / TILE_SIZE);
    const tileRow = Math.floor(cy / TILE_SIZE);
    const localX = cx - tileCol * TILE_SIZE;
    const localY = cy - tileRow * TILE_SIZE;
    const rgba = tileGrid.get(`${txMin + tileCol}:${tyMin + tileRow}`);
    if (!rgba) return 0;
    const o = (localY * TILE_SIZE + localX) * 4;
    const v = rgba[o] * 256 + rgba[o + 1] + rgba[o + 2] / 256 - 32768;
    return Number.isFinite(v) && v > -500 ? v : 0;
  };

  const elevation = new Float32Array(width * height);

  for (let j = 0; j < height; j++) {
    const mercY = bounds.minMercY + (j / (height - 1)) * (bounds.maxMercY - bounds.minMercY);
    const fy = Math.max(
      0,
      Math.min(stitchH - 1, (mercYToTileY(mercY, zoom) - tyMin) * TILE_SIZE)
    );
    const y0 = Math.floor(fy);
    const y1 = Math.min(stitchH - 1, y0 + 1);
    const ty = fy - y0;

    for (let i = 0; i < width; i++) {
      const lon = bounds.minLon + (i / (width - 1)) * (bounds.maxLon - bounds.minLon);
      const fx = Math.max(
        0,
        Math.min(stitchW - 1, (lonToTileX(lon, zoom) - txMin) * TILE_SIZE)
      );
      const x0 = Math.floor(fx);
      const x1 = Math.min(stitchW - 1, x0 + 1);
      const tx = fx - x0;

      const e00 = decodeAt(x0, y0);
      const e10 = decodeAt(x1, y0);
      const e01 = decodeAt(x0, y1);
      const e11 = decodeAt(x1, y1);
      const top = e00 * (1 - tx) + e10 * tx;
      const bot = e01 * (1 - tx) + e11 * tx;
      elevation[j * width + i] = top * (1 - ty) + bot * ty;
    }
  }

  return { elevation, zoom };
}

/**
 * Carve realistic nearshore bathymetry ONLY on connected open-ocean/bay water cells
 * (elev <= 0.38m connected to outer viewport edges) while leaving inland below-sea-level
 * levee basins untouched at their true USGS/SRTM elevations.
 */
function carveCoastalBathymetryAndPickProbes(
  elevation: Float32Array,
  width: number,
  height: number
): {
  openEdges: OceanBoundaryMask;
  oceanRefNorm: { x: number; y: number };
  innerProbeNorm: { x: number; y: number };
  connectedWaterCount: number;
} {
  const n = width * height;
  const openWater = new Uint8Array(n);
  const queue = new Int32Array(n);
  const waterThreshold = 0.38;

  let head = 0;
  let tail = 0;
  const trySeed = (idx: number) => {
    if (openWater[idx] === 0 && elevation[idx] <= waterThreshold) {
      openWater[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let i = 0; i < width; i++) {
    trySeed(i);
    trySeed((height - 1) * width + i);
  }
  for (let j = 0; j < height; j++) {
    trySeed(j * width);
    trySeed(j * width + width - 1);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0 && openWater[idx - 1] === 0 && elevation[idx - 1] <= waterThreshold) {
      openWater[idx - 1] = 1;
      queue[tail++] = idx - 1;
    }
    if (x < width - 1 && openWater[idx + 1] === 0 && elevation[idx + 1] <= waterThreshold) {
      openWater[idx + 1] = 1;
      queue[tail++] = idx + 1;
    }
    if (y > 0 && openWater[idx - width] === 0 && elevation[idx - width] <= waterThreshold) {
      openWater[idx - width] = 1;
      queue[tail++] = idx - width;
    }
    if (y < height - 1 && openWater[idx + width] === 0 && elevation[idx + width] <= waterThreshold) {
      openWater[idx + width] = 1;
      queue[tail++] = idx + width;
    }
  }
  const waterCount = tail;

  let sW = 0, nW = 0, wW = 0, eW = 0;
  for (let i = 0; i < width; i++) {
    if (openWater[i]) sW++;
    if (openWater[(height - 1) * width + i]) nW++;
  }
  for (let j = 0; j < height; j++) {
    if (openWater[j * width]) wW++;
    if (openWater[j * width + width - 1]) eW++;
  }
  const activeEdges: OceanBoundaryMask = {
    south: sW > 0,
    north: nW > 0,
    west: wW > 0,
    east: eW > 0,
  };

  const shoreDist = new Int16Array(n);
  shoreDist.fill(-1);
  head = 0;
  tail = 0;

  for (let idx = 0; idx < n; idx++) {
    if (openWater[idx] === 0) {
      shoreDist[idx] = 0;
      queue[tail++] = idx;
    }
  }

  while (head < tail) {
    const idx = queue[head++];
    const d = shoreDist[idx] + 1;
    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0 && shoreDist[idx - 1] === -1) {
      shoreDist[idx - 1] = d;
      queue[tail++] = idx - 1;
    }
    if (x < width - 1 && shoreDist[idx + 1] === -1) {
      shoreDist[idx + 1] = d;
      queue[tail++] = idx + 1;
    }
    if (y > 0 && shoreDist[idx - width] === -1) {
      shoreDist[idx - width] = d;
      queue[tail++] = idx - width;
    }
    if (y < height - 1 && shoreDist[idx + width] === -1) {
      shoreDist[idx + width] = d;
      queue[tail++] = idx + width;
    }
  }

  for (let idx = 0; idx < n; idx++) {
    if (openWater[idx] === 1) {
      const dist = shoreDist[idx] > 0 ? shoreDist[idx] : 16;
      const shelfDepth = Math.min(13.5, 1.4 + 0.36 * dist);
      if (elevation[idx] > -shelfDepth) {
        elevation[idx] = -shelfDepth;
      }
    }
  }

  let bestOceanIdx = 0;
  let bestOceanDepth = 1e9;
  const checkOceanCell = (idx: number) => {
    if (openWater[idx] === 1 && elevation[idx] < bestOceanDepth) {
      bestOceanDepth = elevation[idx];
      bestOceanIdx = idx;
    }
  };
  for (let i = 0; i < width; i++) {
    if (activeEdges.south) checkOceanCell(i);
    if (activeEdges.north) checkOceanCell((height - 1) * width + i);
  }
  for (let j = 0; j < height; j++) {
    if (activeEdges.west) checkOceanCell(j * width);
    if (activeEdges.east) checkOceanCell(j * width + width - 1);
  }

  const oceanRefNorm = {
    x: (bestOceanIdx % width) / Math.max(1, width - 1),
    y: Math.floor(bestOceanIdx / width) / Math.max(1, height - 1),
  };

  // Pick inner shoreline harbor cell near center of viewport
  let bestInnerIdx = bestOceanIdx;
  let bestInnerScore = 1e9;

  for (let j = 2; j < height - 2; j++) {
    const ny = j / (height - 1);
    for (let i = 2; i < width - 2; i++) {
      const idx = j * width + i;
      if (openWater[idx] !== 1 || shoreDist[idx] < 1 || shoreDist[idx] > 10) continue;
      const nx = i / (width - 1);
      const distToCenter = Math.hypot(nx - 0.5, ny - 0.5);
      const distToOcean = Math.hypot(nx - oceanRefNorm.x, ny - oceanRefNorm.y);
      const score = distToCenter - distToOcean * 0.25;
      if (score < bestInnerScore) {
        bestInnerScore = score;
        bestInnerIdx = idx;
      }
    }
  }

  const innerProbeNorm = {
    x: (bestInnerIdx % width) / Math.max(1, width - 1),
    y: Math.floor(bestInnerIdx / width) / Math.max(1, height - 1),
  };

  return {
    openEdges: activeEdges,
    oceanRefNorm,
    innerProbeNorm,
    connectedWaterCount: waterCount,
  };
}

function computeMinMax(arr: Float32Array): { minElev: number; maxElev: number } {
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v < minElev) minElev = v;
    if (v > maxElev) maxElev = v;
  }
  return { minElev, maxElev };
}

/** Lightweight blank/flat initial DEM placeholder while first real Terrarium tiles download */
export function buildPlaceholderDem(bounds: DemGeoBounds, name: string): DemGrid {
  const w = 64;
  const h = 48;
  const elevation = new Float32Array(w * h);
  elevation.fill(5);
  const { widthKm, heightKm } = estimateBoundsSpanKm(bounds);
  return {
    id: `placeholder-${bounds.minLat.toFixed(2)}-${bounds.minLon.toFixed(2)}`,
    name,
    subtitle: `Loading USGS / Terrarium DEM · ${Math.round(widthKm)}×${Math.round(heightKm)} km`,
    width: w,
    height: h,
    cellSizeM: Math.round((widthKm * 1000) / w),
    elevation,
    minElev: 5,
    maxElev: 5,
    openEdges: { south: false, north: false, west: false, east: false },
    hasCoastline: false,
    oceanRefNorm: { x: 0.5, y: 0.05 },
    innerProbeNorm: { x: 0.5, y: 0.5 },
    source: 'fallback',
    geoBounds: bounds,
  };
}

/**
 * Dynamically load real global USGS/SRTM Terrarium elevation tiles for ANY visible
 * map viewport on Earth, expanding automatically if zoomed in near a coast or zoomed out regionally.
 */
export async function loadViewportDem(
  viewport: ViewportLatLonBounds,
  label: string,
  size = VIEWPORT_DEM_GRID_SIZE,
  signal?: AbortSignal
): Promise<DemGrid> {
  const latSpan = Math.max(0.015, viewport.maxLat - viewport.minLat);
  const lonSpan = Math.max(0.015, viewport.maxLon - viewport.minLon);

  // Cap ultra-wide zoom-out to ~1100 km regional span so elevation remains crisp
  const clampedLatSpan = Math.min(9.5, latSpan * 1.24);
  const clampedLonSpan = Math.min(13.0, lonSpan * 1.24);
  const centerLat = 0.5 * (viewport.minLat + viewport.maxLat);
  const centerLon = 0.5 * (viewport.minLon + viewport.maxLon);

  let bounds = buildGeoBounds(
    centerLat - clampedLatSpan * 0.5,
    centerLat + clampedLatSpan * 0.5,
    centerLon - clampedLonSpan * 0.5,
    centerLon + clampedLonSpan * 0.5
  );

  const mercW = ((bounds.maxLon - bounds.minLon) * Math.PI) / 180;
  const mercH = bounds.maxMercY - bounds.minMercY;
  const aspect = Math.max(0.55, Math.min(1.9, mercW / Math.max(1e-6, mercH)));
  const gridW = Math.round(size * Math.sqrt(aspect));
  const gridH = Math.round(size / Math.sqrt(aspect));

  let { elevation, zoom } = await fetchElevationGridForBounds(bounds, gridW, gridH, signal);
  let probes = carveCoastalBathymetryAndPickProbes(elevation, gridW, gridH);

  // If zoomed tightly into an inland neighborhood just off the shore, expand gently once to catch nearby sea
  if (probes.connectedWaterCount < 16 && clampedLatSpan < 0.35) {
    bounds = buildGeoBounds(
      centerLat - Math.max(0.24, clampedLatSpan * 1.8),
      centerLat + Math.max(0.24, clampedLatSpan * 1.8),
      centerLon - Math.max(0.32, clampedLonSpan * 1.8),
      centerLon + Math.max(0.32, clampedLonSpan * 1.8)
    );
    const expanded = await fetchElevationGridForBounds(bounds, gridW, gridH, signal);
    elevation = expanded.elevation;
    zoom = expanded.zoom;
    probes = carveCoastalBathymetryAndPickProbes(elevation, gridW, gridH);
  }

  const { widthKm, heightKm } = estimateBoundsSpanKm(bounds);
  const cellSizeM = Math.max(
    18,
    Math.round(0.5 * ((widthKm * 1000) / gridW + (heightKm * 1000) / gridH))
  );
  const { minElev, maxElev } = computeMinMax(elevation);

  void mercYToLat;

  return {
    id: `dem-z${zoom}-${bounds.minLat.toFixed(3)}-${bounds.minLon.toFixed(3)}`,
    name: label,
    subtitle: `USGS / Terrarium z${zoom} · ${Math.round(widthKm)}×${Math.round(heightKm)} km`,
    width: gridW,
    height: gridH,
    cellSizeM,
    elevation,
    minElev,
    maxElev,
    openEdges: probes.openEdges,
    hasCoastline: probes.connectedWaterCount >= 16,
    oceanRefNorm: probes.oceanRefNorm,
    innerProbeNorm: probes.innerProbeNorm,
    source: 'terrarium',
    geoBounds: bounds,
  };
}
