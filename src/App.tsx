import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { latLonToNorm, normToLatLon, type DemGrid } from './data/dem.ts';
import {
  boundsAroundCenter,
  buildPlaceholderDem,
  getViewportDemGridSize,
  loadViewportDem,
  type ViewportLatLonBounds,
} from './data/demTiles.ts';
import {
  INITIAL_METRO_VIEW,
  type PlaceSearchResult,
} from './data/geocode.ts';
import {
  DEFAULT_MOON2_CONFIG,
  DEFAULT_ORBITAL_SYSTEM,
  evaluateOrbitalSystem,
  type Moon2Config,
  type OrbitalSystemConfig,
} from './physics/orbit.ts';
import {
  evaluateTideHeight,
  scanTideRegimes,
  type TideRegimeId,
  type TideRegimeMarker,
} from './physics/tides.ts';
import {
  BathtubSolver,
  type SimulationFieldSnapshot,
} from './sim/bathtub.ts';
import { HydrodynamicWorkerClient } from './sim/hydrodynamic.ts';
import {
  StreetMapViewport,
  type BasemapStyle,
  type MapFlyTarget,
} from './render/StreetMapViewport.tsx';
import {
  sampleInspectionPoint,
  type InspectionPoint,
  type UnitSystem,
} from './render/inspection.ts';
import { ControlsPanel, type SolverMode } from './ui/ControlsPanel.tsx';
import { TimelineBar } from './ui/TimelineBar.tsx';
import { InspectorOverlay } from './ui/InspectorOverlay.tsx';

export const App: React.FC = () => {
  const [activeLabel, setActiveLabel] = useState<string>(INITIAL_METRO_VIEW.label);
  const [tilesLoading, setTilesLoading] = useState<boolean>(true);
  const [flyTarget, setFlyTarget] = useState<MapFlyTarget | null>(null);
  const [dem, setDem] = useState<DemGrid>(() =>
    buildPlaceholderDem(
      boundsAroundCenter(INITIAL_METRO_VIEW.lat, INITIAL_METRO_VIEW.lon, INITIAL_METRO_VIEW.spanKm),
      INITIAL_METRO_VIEW.label
    )
  );
  const demAbortRef = useRef<AbortController | null>(null);
  const activeLabelRef = useRef(activeLabel);
  const activeAnchorRef = useRef<{ lat: number; lon: number }>({
    lat: INITIAL_METRO_VIEW.lat,
    lon: INITIAL_METRO_VIEW.lon,
  });

  const [orbitalConfig, setOrbitalConfig] = useState<OrbitalSystemConfig>(() => ({
    ...DEFAULT_ORBITAL_SYSTEM,
    moon1BaseAmplitudeM: INITIAL_METRO_VIEW.moon1BaseAmplitudeM,
    siteLatitudeDeg: INITIAL_METRO_VIEW.lat,
  }));
  const [solverMode, setSolverMode] = useState<SolverMode>('bathtub');
  const [units, setUnits] = useState<UnitSystem>('imperial');

  // 2D street map layer state (Light Streets default)
  const [basemap, setBasemap] = useState<BasemapStyle>('light');
  const [waterOpacity, setWaterOpacity] = useState<number>(0.76);
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [showFloodEdge, setShowFloodEdge] = useState<boolean>(true);
  const [showContours, setShowContours] = useState<boolean>(false);
  const [showFlowArrows, setShowFlowArrows] = useState<boolean>(true);

  const cycleScan = useMemo(() => scanTideRegimes(orbitalConfig), [orbitalConfig]);

  // Lock to Peak High Tide by default so adjusting Moon 2 sliders pushes peak tides inland live
  const [lockedRegime, setLockedRegime] = useState<TideRegimeId | null>('peak-high');
  const [rawTimeHours, setRawTimeHours] = useState<number>(
    () => cycleScan.markers['peak-high'].timeHours
  );
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [speedHoursPerSec, setSpeedHoursPerSec] = useState<number>(1.5);

  const timeHours =
    !isPlaying && lockedRegime
      ? cycleScan.markers[lockedRegime].timeHours
      : rawTimeHours > cycleScan.windowHours
        ? rawTimeHours % cycleScan.windowHours
        : rawTimeHours;

  const [hoverPoint, setHoverPoint] = useState<InspectionPoint | null>(null);
  const [pinnedLatLon, setPinnedLatLon] = useState<{ lat: number; lon: number } | null>(null);

  const pinnedCoords = useMemo<{ normX: number; normY: number } | null>(() => {
    if (!pinnedLatLon) return null;
    const { normX, normY } = latLonToNorm(pinnedLatLon.lat, pinnedLatLon.lon, dem.geoBounds);
    if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return null;
    return { normX, normY };
  }, [pinnedLatLon, dem.geoBounds]);

  const handlePinNormCoords = useCallback(
    (coords: { normX: number; normY: number } | null) => {
      if (!coords) {
        setPinnedLatLon(null);
        return;
      }
      setPinnedLatLon(normToLatLon(coords.normX, coords.normY, dem.geoBounds));
    },
    [dem.geoBounds]
  );

  const [bathtubSolver] = useState<BathtubSolver>(() => new BathtubSolver());
  const [hydroSnapshot, setHydroSnapshot] = useState<SimulationFieldSnapshot | null>(null);
  const [hydroPreviewOverride, setHydroPreviewOverride] = useState<boolean>(false);
  const [hydroBusy, setHydroBusy] = useState<boolean>(false);

  const bathtubSnapshot = useMemo<SimulationFieldSnapshot | null>(() => {
    if (solverMode === 'bathtub' || hydroPreviewOverride || !hydroSnapshot) {
      return bathtubSolver.solve(dem, orbitalConfig, timeHours);
    }
    return null;
  }, [bathtubSolver, dem, hydroPreviewOverride, hydroSnapshot, orbitalConfig, solverMode, timeHours]);

  const snapshot: SimulationFieldSnapshot =
    solverMode === 'hydrodynamic' && !hydroPreviewOverride && hydroSnapshot
      ? hydroSnapshot
      : (bathtubSnapshot ?? bathtubSolver.solve(dem, orbitalConfig, timeHours));

  const solverModeRef = useRef(solverMode);
  const demRef = useRef(dem);
  const orbitalConfigRef = useRef(orbitalConfig);
  const timeHoursRef = useRef(timeHours);
  const windowHoursRef = useRef(cycleScan.windowHours);
  const speedRef = useRef(speedHoursPerSec);

  useEffect(() => {
    solverModeRef.current = solverMode;
    demRef.current = dem;
    activeLabelRef.current = activeLabel;
    orbitalConfigRef.current = orbitalConfig;
    timeHoursRef.current = timeHours;
    windowHoursRef.current = cycleScan.windowHours;
    speedRef.current = speedHoursPerSec;
  }, [
    solverMode,
    dem,
    activeLabel,
    orbitalConfig,
    timeHours,
    cycleScan.windowHours,
    speedHoursPerSec,
  ]);

  const workerClientRef = useRef<HydrodynamicWorkerClient | null>(null);

  useEffect(() => {
    const client = new HydrodynamicWorkerClient(
      (nextSnap) => {
        if (solverModeRef.current === 'hydrodynamic') {
          setHydroPreviewOverride(false);
          setHydroSnapshot(nextSnap);
        }
      },
      (busy) => setHydroBusy(busy)
    );
    client.setDem(demRef.current);
    workerClientRef.current = client;

    return () => {
      client.dispose();
      workerClientRef.current = null;
    };
  }, []);

  useEffect(() => {
    workerClientRef.current?.setDem(dem);
    if (solverModeRef.current === 'hydrodynamic') {
      workerClientRef.current?.requestWarmStart(orbitalConfigRef.current, timeHoursRef.current, 1.5);
    }
  }, [dem]);

  const handleSolverModeChange = useCallback((nextMode: SolverMode) => {
    setSolverMode(nextMode);
    if (nextMode === 'bathtub') {
      setHydroBusy(false);
      setHydroPreviewOverride(false);
    } else {
      setHydroPreviewOverride(false);
      workerClientRef.current?.requestWarmStart(orbitalConfigRef.current, timeHoursRef.current, 1.6);
    }
  }, []);

  useEffect(() => {
    if (solverMode !== 'hydrodynamic') return;
    const timer = window.setTimeout(() => {
      workerClientRef.current?.requestWarmStart(orbitalConfig, timeHoursRef.current, 1.4);
    }, 90);
    return () => window.clearTimeout(timer);
  }, [orbitalConfig, solverMode, lockedRegime]);

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const dtSec = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      if (dtSec <= 0) return;

      let nextT = timeHoursRef.current + dtSec * speedRef.current;
      const maxT = windowHoursRef.current;
      let wrapped = false;
      if (nextT >= maxT) {
        nextT = nextT % maxT;
        wrapped = true;
      }
      timeHoursRef.current = nextT;
      setRawTimeHours(nextT);

      if (solverModeRef.current === 'hydrodynamic') {
        if (wrapped) {
          workerClientRef.current?.requestWarmStart(orbitalConfigRef.current, nextT, 1.2);
        } else {
          workerClientRef.current?.requestStep(orbitalConfigRef.current, nextT);
        }
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      if (!prev) {
        setRawTimeHours(timeHoursRef.current);
        setLockedRegime(null);
      }
      return !prev;
    });
  }, []);

  const handleScrubTime = useCallback((nextTime: number, isFinal = true) => {
    const clamped = Math.max(0, Math.min(windowHoursRef.current, nextTime));
    setLockedRegime(null);
    timeHoursRef.current = clamped;
    setRawTimeHours(clamped);

    if (solverModeRef.current === 'hydrodynamic') {
      if (isFinal) {
        setHydroPreviewOverride(false);
        workerClientRef.current?.requestWarmStart(orbitalConfigRef.current, clamped, 1.6);
      } else {
        setHydroPreviewOverride(true);
      }
    }
  }, []);

  const handleSelectRegime = useCallback((marker: TideRegimeMarker) => {
    setIsPlaying(false);
    setLockedRegime(marker.id);
    timeHoursRef.current = marker.timeHours;
    setRawTimeHours(marker.timeHours);

    if (solverModeRef.current === 'hydrodynamic') {
      setHydroPreviewOverride(false);
      workerClientRef.current?.requestWarmStart(orbitalConfigRef.current, marker.timeHours, 1.8);
    }
  }, []);

  const handleMoon2Change = useCallback((patch: Partial<Moon2Config>) => {
    setOrbitalConfig((prev) => ({
      ...prev,
      moon2: { ...prev.moon2, ...patch },
    }));
  }, []);

  const handleBaselineAmpChange = useCallback((ampM: number) => {
    setOrbitalConfig((prev) => ({ ...prev, moon1BaseAmplitudeM: ampM }));
  }, []);

  const handleToggleSun = useCallback((includeSun: boolean) => {
    setOrbitalConfig((prev) => ({ ...prev, includeSun }));
  }, []);

  const handleResetMoon2 = useCallback(() => {
    setOrbitalConfig((prev) => ({
      ...prev,
      moon2: { ...DEFAULT_MOON2_CONFIG },
    }));
  }, []);

  // Load real Terrarium elevation tiles for wherever the user scrolls, pans, or searches
  const handleViewportChange = useCallback(
    (
      viewport: ViewportLatLonBounds,
      _zoom: number,
      immediate = false,
      overrideLabel?: string
    ) => {
      const curDem = demRef.current;
      const curBounds = curDem.geoBounds;
      const curLatSpan = curBounds.maxLat - curBounds.minLat;
      const curLonSpan = curBounds.maxLon - curBounds.minLon;
      const viewLatSpan = viewport.maxLat - viewport.minLat;
      const viewLonSpan = viewport.maxLon - viewport.minLon;

      const extendsOutside =
        viewport.minLat < curBounds.minLat + curLatSpan * 0.04 ||
        viewport.maxLat > curBounds.maxLat - curLatSpan * 0.04 ||
        viewport.minLon < curBounds.minLon + curLonSpan * 0.04 ||
        viewport.maxLon > curBounds.maxLon - curLonSpan * 0.04;

      const zoomedInSignificantly =
        viewLatSpan < curLatSpan * 0.52 && viewLonSpan < curLonSpan * 0.52;
      const zoomedOutSignificantly =
        viewLatSpan > curLatSpan * 1.15 || viewLonSpan > curLonSpan * 1.15;

      if (
        !immediate &&
        curDem.source === 'terrarium' &&
        !extendsOutside &&
        !zoomedInSignificantly &&
        !zoomedOutSignificantly
      ) {
        return;
      }

      const centerLat = 0.5 * (viewport.minLat + viewport.maxLat);
      const centerLon = 0.5 * (viewport.minLon + viewport.maxLon);
      if (Math.abs(centerLat - orbitalConfigRef.current.siteLatitudeDeg) > 0.75) {
        setOrbitalConfig((prev) => ({ ...prev, siteLatitudeDeg: centerLat }));
      }

      let label: string;
      if (overrideLabel) {
        label = overrideLabel;
        activeLabelRef.current = overrideLabel;
        activeAnchorRef.current = { lat: centerLat, lon: centerLon };
        setActiveLabel(overrideLabel);
      } else if (immediate) {
        label = activeLabelRef.current;
      } else {
        const anchor = activeAnchorRef.current;
        const pannedFar = Math.hypot(centerLat - anchor.lat, centerLon - anchor.lon) > 1.25;
        label = pannedFar
          ? `${Math.abs(centerLat).toFixed(2)}°${centerLat >= 0 ? 'N' : 'S'}, ${Math.abs(centerLon).toFixed(2)}°${centerLon >= 0 ? 'E' : 'W'}`
          : activeLabelRef.current;
      }

      demAbortRef.current?.abort();
      const controller = new AbortController();
      demAbortRef.current = controller;
      setTilesLoading(true);

      loadViewportDem(viewport, label, getViewportDemGridSize(), controller.signal)
        .then((nextDem) => {
          if (controller.signal.aborted) return;
          setDem(nextDem);
          setTilesLoading(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setTilesLoading(false);
          }
        });
    },
    []
  );

  // Fly map to any searched city
  const handleSelectPlace = useCallback((place: PlaceSearchResult) => {
    const label = place.subtitle ? `${place.name}, ${place.subtitle}` : place.name;
    activeLabelRef.current = label;
    activeAnchorRef.current = { lat: place.lat, lon: place.lon };
    setActiveLabel(label);
    setPinnedLatLon(null);
    setOrbitalConfig((prev) => ({
      ...prev,
      siteLatitudeDeg: place.lat,
    }));
    setFlyTarget({
      lat: place.lat,
      lon: place.lon,
      zoom: place.zoom,
      label,
      nonce: Date.now(),
    });
  }, []);

  const orbitalState = useMemo(
    () => evaluateOrbitalSystem(orbitalConfig, timeHours),
    [orbitalConfig, timeHours]
  );

  const instantTide = useMemo(
    () => evaluateTideHeight(orbitalConfig, timeHours, 0.5, 0.5, orbitalState),
    [orbitalConfig, timeHours, orbitalState]
  );

  const activeRegime = useMemo<TideRegimeId | null>(() => {
    if (!isPlaying && lockedRegime) return lockedRegime;
    let best: TideRegimeId | null = null;
    let bestDist = 1.25;
    for (const m of cycleScan.markerList) {
      const d = Math.abs(m.timeHours - timeHours);
      if (d < bestDist) {
        bestDist = d;
        best = m.id;
      }
    }
    return best;
  }, [cycleScan.markerList, isPlaying, lockedRegime, timeHours]);

  const pinnedPoint = useMemo<InspectionPoint | null>(() => {
    if (!pinnedCoords) return null;
    return sampleInspectionPoint(
      dem,
      snapshot,
      pinnedCoords.normX,
      pinnedCoords.normY,
      cycleScan.minTideM,
      cycleScan.maxTideM
    );
  }, [pinnedCoords, dem, snapshot, cycleScan.minTideM, cycleScan.maxTideM]);

  return (
    <div className="app-shell">
      <ControlsPanel
        solverMode={solverMode}
        onSolverModeChange={handleSolverModeChange}
        telemetry={snapshot?.stats ?? null}
        hydroBusy={hydroBusy}
        orbitalConfig={orbitalConfig}
        orbitalState={orbitalState}
        onMoon2Change={handleMoon2Change}
        onBaselineAmpChange={handleBaselineAmpChange}
        onToggleSun={handleToggleSun}
        onResetMoon2={handleResetMoon2}
        basemap={basemap}
        onBasemapChange={setBasemap}
        waterOpacity={waterOpacity}
        onWaterOpacityChange={setWaterOpacity}
        showLabels={showLabels}
        onToggleLabels={() => setShowLabels((v) => !v)}
        showFloodEdge={showFloodEdge}
        onToggleFloodEdge={() => setShowFloodEdge((v) => !v)}
        showContours={showContours}
        onToggleContours={() => setShowContours((v) => !v)}
        showFlowArrows={showFlowArrows}
        onToggleFlowArrows={() => setShowFlowArrows((v) => !v)}
      />

      <main className="stage-column">
        <div className="viewport-frame">
          <StreetMapViewport
            dem={dem}
            snapshot={snapshot}
            basemap={basemap}
            waterOpacity={waterOpacity}
            showLabels={showLabels}
            showContours={showContours}
            showFloodEdge={showFloodEdge}
            showFlowArrows={showFlowArrows}
            tilesLoading={tilesLoading}
            minCycleTideM={cycleScan.minTideM}
            maxCycleTideM={cycleScan.maxTideM}
            flyTarget={flyTarget}
            pinnedCoords={pinnedCoords}
            onViewportChange={handleViewportChange}
            onHoverChange={setHoverPoint}
            onPinChange={handlePinNormCoords}
          />
          <InspectorOverlay
            dem={dem}
            snapshot={snapshot}
            hoverPoint={hoverPoint}
            pinnedPoint={pinnedPoint}
            solverMode={solverMode}
            units={units}
            onUnitsChange={setUnits}
            onPinCoords={handlePinNormCoords}
            onSelectPlace={handleSelectPlace}
          />
        </div>

        <TimelineBar
          cycleScan={cycleScan}
          timeHours={timeHours}
          currentTideM={instantTide.tideM}
          currentMoon1M={instantTide.moon1M}
          currentMoon2M={instantTide.moon2M}
          isPlaying={isPlaying}
          speedHoursPerSec={speedHoursPerSec}
          activeRegime={activeRegime}
          onTogglePlay={handleTogglePlay}
          onSpeedChange={setSpeedHoursPerSec}
          onScrubTime={handleScrubTime}
          onSelectRegime={handleSelectRegime}
        />
      </main>
    </div>
  );
};

export default App;
