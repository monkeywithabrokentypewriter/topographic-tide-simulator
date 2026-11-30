import React, { useCallback, useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Loader2, LocateFixed, Minus, Plus } from 'lucide-react';
import { latLonToNorm, normToLatLon, type DemGrid } from '../data/dem.ts';
import type { ViewportLatLonBounds } from '../data/demTiles.ts';
import { INITIAL_METRO_VIEW } from '../data/geocode.ts';
import type { SimulationFieldSnapshot } from '../sim/bathtub.ts';
import { sampleInspectionPoint, type InspectionPoint } from './inspection.ts';

export type BasemapStyle = 'light' | 'dark' | 'satellite';

export interface MapFlyTarget {
  lat: number;
  lon: number;
  zoom: number;
  label: string;
  nonce: number;
}

export interface StreetMapViewportProps {
  dem: DemGrid;
  snapshot: SimulationFieldSnapshot | null;
  basemap: BasemapStyle;
  waterOpacity: number;
  showLabels: boolean;
  showContours: boolean;
  showFloodEdge: boolean;
  showFlowArrows: boolean;
  tilesLoading: boolean;
  minCycleTideM: number;
  maxCycleTideM: number;
  flyTarget: MapFlyTarget | null;
  pinnedCoords: { normX: number; normY: number } | null;
  onViewportChange: (
    bounds: ViewportLatLonBounds,
    zoom: number,
    immediate?: boolean,
    overrideLabel?: string
  ) => void;
  onHoverChange: (point: InspectionPoint | null) => void;
  onPinChange: (coords: { normX: number; normY: number } | null) => void;
}

const ESRI_BASE = import.meta.env.DEV
  ? '/api/esri'
  : 'https://server.arcgisonline.com/ArcGIS/rest/services';

const BASEMAP_URLS: Record<
  BasemapStyle,
  { base: string; labels: string; attribution: string }
> = {
  light: {
    base: `${ESRI_BASE}/World_Street_Map/MapServer/tile/{z}/{y}/{x}`,
    labels: `${ESRI_BASE}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`,
    attribution: 'Tiles &copy; Esri — DeLorme, NAVTEQ, USGS, OpenStreetMap contributors',
  },
  dark: {
    base: `${ESRI_BASE}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
    labels: `${ESRI_BASE}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`,
    attribution: 'Tiles &copy; Esri, HERE, Garmin, OpenStreetMap contributors',
  },
  satellite: {
    base: `${ESRI_BASE}/World_Imagery/MapServer/tile/{z}/{y}/{x}`,
    labels: `${ESRI_BASE}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`,
    attribution: 'Tiles &copy; Esri, Maxar, Earthstar Geographics',
  },
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export const StreetMapViewport: React.FC<StreetMapViewportProps> = ({
  dem,
  snapshot,
  basemap,
  waterOpacity,
  showLabels,
  showContours,
  showFloodEdge,
  showFlowArrows,
  tilesLoading,
  minCycleTideM,
  maxCycleTideM,
  flyTarget,
  pinnedCoords,
  onViewportChange,
  onHoverChange,
  onPinChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const floodPaneRef = useRef<HTMLElement | null>(null);
  const baseTileRef = useRef<L.TileLayer | null>(null);
  const labelTileRef = useRef<L.TileLayer | null>(null);
  const floodCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const flowCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pinMarkerRef = useRef<L.Marker | null>(null);
  const gaugeMarkersRef = useRef<{ ocean: L.CircleMarker | null; inner: L.CircleMarker | null }>({
    ocean: null,
    inner: null,
  });
  const lastFlyNonceRef = useRef<number>(0);
  const moveDebounceRef = useRef<number | null>(null);

  const stateRef = useRef({
    dem,
    snapshot,
    basemap,
    waterOpacity,
    showContours,
    showFloodEdge,
    showFlowArrows,
    minCycleTideM,
    maxCycleTideM,
    onViewportChange,
    onHoverChange,
    onPinChange,
  });

  useEffect(() => {
    stateRef.current = {
      dem,
      snapshot,
      basemap,
      waterOpacity,
      showContours,
      showFloodEdge,
      showFlowArrows,
      minCycleTideM,
      maxCycleTideM,
      onViewportChange,
      onHoverChange,
      onPinChange,
    };
  }, [
    dem,
    snapshot,
    basemap,
    waterOpacity,
    showContours,
    showFloodEdge,
    showFlowArrows,
    minCycleTideM,
    maxCycleTideM,
    onViewportChange,
    onHoverChange,
    onPinChange,
  ]);

  /** Render the georeferenced inundation, exposed tidal flat, basin hatching, and contour raster */
  const renderOffscreenFloodRaster = useCallback(() => {
    const {
      dem: curDem,
      snapshot: curSnap,
      basemap: curBase,
      waterOpacity: curOpacity,
      showContours: curContours,
      showFloodEdge: curEdge,
    } = stateRef.current;

    if (!offscreenCanvasRef.current) {
      offscreenCanvasRef.current = document.createElement('canvas');
    }
    const off = offscreenCanvasRef.current;
    const w = curDem.width;
    const h = curDem.height;
    if (off.width !== w || off.height !== h) {
      off.width = w;
      off.height = h;
    }
    const ctx = off.getContext('2d');
    if (!ctx) return off;

    const img = ctx.createImageData(w, h);
    const data = img.data;
    const elev = curDem.elevation;
    const depthArr = curSnap?.depth ?? null;
    const maskArr = curSnap?.wetMask ?? null;
    const isLight = curBase === 'light';
    const maxAlpha = Math.max(0.2, Math.min(0.95, curOpacity));

    for (let j = 0; j < h; j++) {
      const dstRow = h - 1 - j;
      const rowOffset = j * w;
      for (let i = 0; i < w; i++) {
        const idx = rowOffset + i;
        const z = elev[idx];
        const depth = depthArr ? depthArr[idx] : 0;
        const wetMask = maskArr ? maskArr[idx] : 0;
        const px = (dstRow * w + i) * 4;

        const isLandCell = z > 0.25;

        if (wetMask === 1 && depth > 0.02) {
          if (isLandCell) {
            let isShoreEdge = false;
            if (curEdge && i > 0 && i < w - 1 && j > 0 && j < h - 1 && maskArr) {
              if (
                maskArr[idx - 1] !== 1 ||
                maskArr[idx + 1] !== 1 ||
                maskArr[idx - w] !== 1 ||
                maskArr[idx + w] !== 1
              ) {
                isShoreEdge = true;
              }
            }

            if (isShoreEdge) {
              if (isLight) {
                data[px] = 8;
                data[px + 1] = 102;
                data[px + 2] = 148;
                data[px + 3] = Math.round(Math.min(255, (maxAlpha + 0.24) * 255));
              } else {
                data[px] = 112;
                data[px + 1] = 240;
                data[px + 2] = 232;
                data[px + 3] = Math.round(Math.min(255, (maxAlpha + 0.22) * 255));
              }
            } else {
              const tShallow = clamp01(depth / 1.5);
              const tDeep = clamp01((depth - 1.3) / 4.2);
              const r = isLight
                ? lerp(lerp(82, 42, tShallow), 26, tDeep)
                : lerp(lerp(24, 14, tShallow), 11, tDeep);
              const g = isLight
                ? lerp(lerp(218, 174, tShallow), 116, tDeep)
                : lerp(lerp(186, 128, tShallow), 68, tDeep);
              const b = isLight
                ? lerp(lerp(236, 224, tShallow), 192, tDeep)
                : lerp(lerp(202, 184, tShallow), 138, tDeep);
              const a = lerp(
                maxAlpha * (isLight ? 0.72 : 0.66),
                Math.min(0.95, maxAlpha * 1.12),
                clamp01(depth / 2.0)
              );
              data[px] = r;
              data[px + 1] = g;
              data[px + 2] = b;
              data[px + 3] = Math.round(a * 255);
            }
          } else {
            const tDeep = clamp01(depth / 9.0);
            const r = isLight ? lerp(115, 72, tDeep) : lerp(18, 10, tDeep);
            const g = isLight ? lerp(192, 152, tDeep) : lerp(104, 48, tDeep);
            const b = isLight ? lerp(224, 198, tDeep) : lerp(144, 88, tDeep);
            const a = maxAlpha * (isLight ? 0.28 : 0.42);
            data[px] = r;
            data[px + 1] = g;
            data[px + 2] = b;
            data[px + 3] = Math.round(a * 255);
          }
          continue;
        }

        if (wetMask === 2) {
          const hatch = ((i + j) & 3) < 2;
          data[px] = 224;
          data[px + 1] = 158;
          data[px + 2] = 48;
          data[px + 3] = hatch ? Math.round(maxAlpha * 145) : Math.round(maxAlpha * 42);
          continue;
        }

        if (z < -0.15 && depth <= 0.02) {
          data[px] = isLight ? 214 : 154;
          data[px + 1] = isLight ? 190 : 136;
          data[px + 2] = isLight ? 136 : 94;
          data[px + 3] = Math.round(maxAlpha * 175);
          continue;
        }

        if (curContours && isLandCell && z <= 50) {
          const near5 = Math.abs(z / 5 - Math.round(z / 5)) * 5 < 0.14;
          const near2 = z < 14 && Math.abs(z / 2 - Math.round(z / 2)) * 2 < 0.09;
          if (near5 || near2) {
            data[px] = isLight ? 60 : 185;
            data[px + 1] = isLight ? 72 : 204;
            data[px + 2] = isLight ? 84 : 220;
            data[px + 3] = near5 ? 110 : 54;
            continue;
          }
        }

        data[px + 3] = 0;
      }
    }

    ctx.putImageData(img, 0, 0);
    return off;
  }, []);

  /** Position and draw both the flood overlay canvas and screen-space hydrodynamic flow arrows */
  const repositionAndDrawOverlays = useCallback(() => {
    const map = mapRef.current;
    const floodCanvas = floodCanvasRef.current;
    const flowCanvas = flowCanvasRef.current;
    const off = offscreenCanvasRef.current;
    if (!map || !floodCanvas || !flowCanvas) return;

    const { dem: curDem, snapshot: curSnap, showFlowArrows: curArrows, basemap: curBase } =
      stateRef.current;
    const { minLat, maxLat, minLon, maxLon } = curDem.geoBounds;

    const topLeft = map.latLngToLayerPoint([maxLat, minLon]);
    const bottomRight = map.latLngToLayerPoint([minLat, maxLon]);
    const boxW = Math.max(1, Math.round(bottomRight.x - topLeft.x));
    const boxH = Math.max(1, Math.round(bottomRight.y - topLeft.y));

    L.DomUtil.setPosition(floodCanvas, topLeft);
    floodCanvas.style.width = `${boxW}px`;
    floodCanvas.style.height = `${boxH}px`;

    const drawW = Math.min(1024, Math.max(curDem.width, boxW));
    const drawH = Math.min(1024, Math.max(curDem.height, boxH));
    if (floodCanvas.width !== drawW || floodCanvas.height !== drawH) {
      floodCanvas.width = drawW;
      floodCanvas.height = drawH;
    }

    const fctx = floodCanvas.getContext('2d');
    if (fctx && off) {
      fctx.clearRect(0, 0, drawW, drawH);
      fctx.imageSmoothingEnabled = true;
      fctx.drawImage(off, 0, 0, drawW, drawH);
    }

    const mapSize = map.getSize();
    const origin = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(flowCanvas, origin);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, mapSize.x);
    const ch = Math.max(1, mapSize.y);
    flowCanvas.style.width = `${cw}px`;
    flowCanvas.style.height = `${ch}px`;
    if (flowCanvas.width !== Math.round(cw * dpr) || flowCanvas.height !== Math.round(ch * dpr)) {
      flowCanvas.width = Math.round(cw * dpr);
      flowCanvas.height = Math.round(ch * dpr);
    }

    const vctx = flowCanvas.getContext('2d');
    if (!vctx) return;
    vctx.save();
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    vctx.clearRect(0, 0, cw, ch);

    if (curArrows && curSnap?.velocityU && curSnap?.velocityV) {
      const uArr = curSnap.velocityU;
      const vArr = curSnap.velocityV;
      const dArr = curSnap.depth;
      const spacingPx = 38;
      const isLight = curBase === 'light';

      for (let sy = spacingPx * 0.5; sy < ch; sy += spacingPx) {
        for (let sx = spacingPx * 0.5; sx < cw; sx += spacingPx) {
          const ll = map.containerPointToLatLng([sx, sy]);
          const { normX, normY } = latLonToNorm(ll.lat, ll.lng, curDem.geoBounds);
          if (normX < 0 || normX > 1 || normY < 0 || normY > 1) continue;

          const gx = Math.min(curDem.width - 1, Math.max(0, Math.round(normX * (curDem.width - 1))));
          const gy = Math.min(
            curDem.height - 1,
            Math.max(0, Math.round(normY * (curDem.height - 1)))
          );
          const idx = gy * curDem.width + gx;
          if (dArr[idx] <= 0.08) continue;

          const uc = uArr[idx];
          const vc = vArr[idx];
          const spd = Math.hypot(uc, vc);
          if (spd < 0.05) continue;

          const len = Math.min(20, 7 + spd * 6.5);
          const ang = Math.atan2(-vc, uc);
          const fast = clamp01(spd / 2.0);
          const stroke = isLight
            ? fast > 0.55
              ? '#b45309'
              : '#0b4f6c'
            : fast > 0.55
              ? '#f4c66a'
              : '#79efe6';

          vctx.save();
          vctx.translate(sx, sy);
          vctx.rotate(ang);
          vctx.strokeStyle = stroke;
          vctx.fillStyle = stroke;
          vctx.lineWidth = 1.65;
          vctx.beginPath();
          vctx.moveTo(-len * 0.45, 0);
          vctx.lineTo(len * 0.55, 0);
          vctx.stroke();

          vctx.beginPath();
          vctx.moveTo(len * 0.7, 0);
          vctx.lineTo(len * 0.22, -3.4);
          vctx.lineTo(len * 0.22, 3.4);
          vctx.closePath();
          vctx.fill();
          vctx.restore();
        }
      }
    }
    vctx.restore();
  }, []);

  // Initialize Leaflet 2D map centered on the larger New York City metro area
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const map = L.map(container, {
      center: [INITIAL_METRO_VIEW.lat, INITIAL_METRO_VIEW.lon],
      zoom: INITIAL_METRO_VIEW.zoom,
      minZoom: 5,
      maxZoom: 17,
      zoomControl: false,
    });

    const floodPane = map.createPane('floodPane');
    floodPane.style.zIndex = '320';
    floodPane.style.pointerEvents = 'none';
    floodPaneRef.current = floodPane;

    const labelsPane = map.createPane('labelsPane');
    labelsPane.style.zIndex = '410';
    labelsPane.style.pointerEvents = 'none';

    const flowPane = map.createPane('flowPane');
    flowPane.style.zIndex = '430';
    flowPane.style.pointerEvents = 'none';

    const floodCanvas = L.DomUtil.create('canvas', 'leaflet-flood-canvas', floodPane);
    floodCanvas.style.position = 'absolute';
    floodCanvas.style.pointerEvents = 'none';
    floodCanvasRef.current = floodCanvas;

    const flowCanvas = L.DomUtil.create('canvas', 'leaflet-flow-canvas', flowPane);
    flowCanvas.style.position = 'absolute';
    flowCanvas.style.pointerEvents = 'none';
    flowCanvasRef.current = flowCanvas;

    mapRef.current = map;

    const handleRedraw = () => repositionAndDrawOverlays();
    map.on('move', handleRedraw);
    map.on('zoomend', handleRedraw);
    map.on('viewreset', handleRedraw);
    map.on('resize', handleRedraw);

    map.on('zoomstart', () => {
      if (flowCanvasRef.current) flowCanvasRef.current.style.opacity = '0.25';
    });
    map.on('zoomend', () => {
      if (flowCanvasRef.current) flowCanvasRef.current.style.opacity = '1';
    });

    const emitBounds = (immediate = false) => {
      const m = mapRef.current;
      if (!m) return;
      const b = m.getBounds();
      stateRef.current.onViewportChange(
        {
          minLat: b.getSouth(),
          maxLat: b.getNorth(),
          minLon: b.getWest(),
          maxLon: b.getEast(),
        },
        m.getZoom(),
        immediate
      );
    };

    const scheduleViewportNotify = () => {
      if (moveDebounceRef.current !== null) {
        window.clearTimeout(moveDebounceRef.current);
      }
      moveDebounceRef.current = window.setTimeout(() => emitBounds(false), 260);
    };

    map.on('moveend', scheduleViewportNotify);
    map.on('zoomend', scheduleViewportNotify);

    // Load exact visible NYC metro viewport immediately after map mounts
    const initialEmitTimer = window.setTimeout(() => emitBounds(true), 20);

    // Hover & click street inspection
    map.on('mousemove', (e: L.LeafletMouseEvent) => {
      const s = stateRef.current;
      const { normX, normY } = latLonToNorm(e.latlng.lat, e.latlng.lng, s.dem.geoBounds);
      if (normX < 0 || normX > 1 || normY < 0 || normY > 1) {
        s.onHoverChange(null);
        return;
      }
      s.onHoverChange(
        sampleInspectionPoint(s.dem, s.snapshot, normX, normY, s.minCycleTideM, s.maxCycleTideM)
      );
    });

    map.on('mouseout', () => {
      stateRef.current.onHoverChange(null);
    });

    map.on('click', (e: L.LeafletMouseEvent) => {
      const s = stateRef.current;
      const { normX, normY } = latLonToNorm(e.latlng.lat, e.latlng.lng, s.dem.geoBounds);
      if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return;
      s.onPinChange({ normX, normY });
    });

    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
      repositionAndDrawOverlays();
    });
    ro.observe(container);

    return () => {
      window.clearTimeout(initialEmitTimer);
      if (moveDebounceRef.current !== null) window.clearTimeout(moveDebounceRef.current);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      floodPaneRef.current = null;
      baseTileRef.current = null;
      labelTileRef.current = null;
      floodCanvasRef.current = null;
      flowCanvasRef.current = null;
      pinMarkerRef.current = null;
      gaugeMarkersRef.current = { ocean: null, inner: null };
    };
  }, [repositionAndDrawOverlays]);

  // Fly to searched city smoothly and load its exact elevation viewport
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyTarget || flyTarget.nonce === lastFlyNonceRef.current) return;
    lastFlyNonceRef.current = flyTarget.nonce;

    map.setView([flyTarget.lat, flyTarget.lon], flyTarget.zoom, { animate: false });
    if (moveDebounceRef.current !== null) {
      window.clearTimeout(moveDebounceRef.current);
      moveDebounceRef.current = null;
    }
    const b = map.getBounds();
    stateRef.current.onViewportChange(
      {
        minLat: b.getSouth(),
        maxLat: b.getNorth(),
        minLon: b.getWest(),
        maxLon: b.getEast(),
      },
      map.getZoom(),
      true,
      flyTarget.label
    );
  }, [flyTarget]);

  // Swap street basemap tiles, label overlay, and Light-Streets multiply blend mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (floodPaneRef.current) {
      floodPaneRef.current.style.mixBlendMode = basemap === 'light' ? 'multiply' : 'normal';
    }

    const spec = BASEMAP_URLS[basemap];
    if (baseTileRef.current) {
      map.removeLayer(baseTileRef.current);
    }
    baseTileRef.current = L.tileLayer(spec.base, {
      attribution: spec.attribution,
      maxZoom: 18,
    }).addTo(map);

    if (labelTileRef.current) {
      map.removeLayer(labelTileRef.current);
      labelTileRef.current = null;
    }
    if (showLabels) {
      labelTileRef.current = L.tileLayer(spec.labels, {
        pane: 'labelsPane',
        maxZoom: 18,
        opacity: basemap === 'light' ? 0.62 : 0.9,
      }).addTo(map);
    }
  }, [basemap, showLabels]);

  // Redraw flood raster and flow arrows whenever simulation snapshot or visual layers update
  useEffect(() => {
    renderOffscreenFloodRaster();
    repositionAndDrawOverlays();
  }, [
    dem,
    snapshot,
    basemap,
    waterOpacity,
    showContours,
    showFloodEdge,
    showFlowArrows,
    renderOffscreenFloodRaster,
    repositionAndDrawOverlays,
  ]);

  // Render Ocean Ref & Harbor Probe rings in Hydrodynamic mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (gaugeMarkersRef.current.ocean) map.removeLayer(gaugeMarkersRef.current.ocean);
    if (gaugeMarkersRef.current.inner) map.removeLayer(gaugeMarkersRef.current.inner);
    gaugeMarkersRef.current = { ocean: null, inner: null };

    if (snapshot?.stats.mode === 'hydrodynamic' && dem.hasCoastline) {
      const oceanLL = normToLatLon(dem.oceanRefNorm.x, dem.oceanRefNorm.y, dem.geoBounds);
      const innerLL = normToLatLon(dem.innerProbeNorm.x, dem.innerProbeNorm.y, dem.geoBounds);

      gaugeMarkersRef.current.ocean = L.circleMarker([oceanLL.lat, oceanLL.lon], {
        radius: 5.5,
        color: '#2563eb',
        fillColor: '#60a5fa',
        fillOpacity: 0.7,
        weight: 2,
        interactive: false,
      }).addTo(map);

      gaugeMarkersRef.current.inner = L.circleMarker([innerLL.lat, innerLL.lon], {
        radius: 5.5,
        color: '#0f766e',
        fillColor: '#2dd4bf',
        fillOpacity: 0.7,
        weight: 2,
        interactive: false,
      }).addTo(map);
    }
  }, [dem, snapshot?.stats.mode]);

  // Render Pinned Street Probe marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (pinMarkerRef.current) {
      map.removeLayer(pinMarkerRef.current);
      pinMarkerRef.current = null;
    }

    if (pinnedCoords) {
      const ll = normToLatLon(pinnedCoords.normX, pinnedCoords.normY, dem.geoBounds);
      const icon = L.divIcon({
        className: 'leaflet-probe-pin-wrapper',
        html: '<div class="street-probe-pin"><span class="probe-ring"></span><span class="probe-core"></span></div>',
        iconSize: [20, 20],
        iconAnchor: [10, 10],
      });
      pinMarkerRef.current = L.marker([ll.lat, ll.lon], {
        icon,
        interactive: false,
        zIndexOffset: 250,
      }).addTo(map);
    }
  }, [pinnedCoords, dem.geoBounds]);

  const handleResetToNyc = () => {
    const map = mapRef.current;
    if (!map) return;
    map.setView([INITIAL_METRO_VIEW.lat, INITIAL_METRO_VIEW.lon], INITIAL_METRO_VIEW.zoom, {
      animate: false,
    });
    if (moveDebounceRef.current !== null) {
      window.clearTimeout(moveDebounceRef.current);
      moveDebounceRef.current = null;
    }
    const b = map.getBounds();
    stateRef.current.onViewportChange(
      {
        minLat: b.getSouth(),
        maxLat: b.getNorth(),
        minLon: b.getWest(),
        maxLon: b.getEast(),
      },
      map.getZoom(),
      true,
      INITIAL_METRO_VIEW.label
    );
  };

  return (
    <div className={`street-map-shell basemap-${basemap}`}>
      <div
        ref={containerRef}
        id="street-map-viewport"
        className="street-map-viewport"
        aria-label="Interactive 2D bird's-eye coastal street map"
      />
      {tilesLoading && (
        <div className="tiles-loading-pill" aria-live="polite">
          <Loader2 size={12} className="spin-icon" />
          <span>Loading elevation tiles…</span>
        </div>
      )}
      <div className="map-nav-controls" aria-label="Map zoom and recenter controls">
        <button
          id="btn-map-zoom-in"
          type="button"
          onClick={() => mapRef.current?.zoomIn()}
          title="Zoom in to street level"
          aria-label="Zoom in"
        >
          <Plus size={15} />
        </button>
        <button
          id="btn-map-zoom-out"
          type="button"
          onClick={() => mapRef.current?.zoomOut()}
          title="Zoom out to regional coastline"
          aria-label="Zoom out"
        >
          <Minus size={15} />
        </button>
        <button
          id="btn-map-recenter"
          type="button"
          onClick={handleResetToNyc}
          title="Return to New York City Metro"
          aria-label="Return to New York City Metro"
        >
          <LocateFixed size={15} />
        </button>
      </div>
    </div>
  );
};
