import React, { useEffect, useRef, useState } from 'react';
import {
  Crosshair,
  Loader2,
  MapPin,
  Navigation,
  Pin,
  Search,
  X,
} from 'lucide-react';
import type { DemGrid } from '../data/dem.ts';
import { searchCities, type PlaceSearchResult } from '../data/geocode.ts';
import type { SimulationFieldSnapshot } from '../sim/bathtub.ts';
import {
  formatDepth,
  formatElev,
  formatSpeed,
  type InspectionPoint,
  type UnitSystem,
} from '../render/inspection.ts';
import type { SolverMode } from './ControlsPanel.tsx';

export interface InspectorOverlayProps {
  dem: DemGrid;
  snapshot: SimulationFieldSnapshot | null;
  hoverPoint: InspectionPoint | null;
  pinnedPoint: InspectionPoint | null;
  solverMode: SolverMode;
  units: UnitSystem;
  onUnitsChange: (units: UnitSystem) => void;
  onPinCoords: (coords: { normX: number; normY: number } | null) => void;
  onSelectPlace: (place: PlaceSearchResult) => void;
}

const ZoneBadge: React.FC<{ point: InspectionPoint }> = ({ point }) => {
  if (point.wetState === 1 && point.depthM > 0.02) {
    if (point.elevationM > 0.25) {
      return <span className="zone-badge zone-flooded">Flooded Land</span>;
    }
    return <span className="zone-badge zone-wet">Open Water</span>;
  }
  if (point.wetState === 2) {
    return <span className="zone-badge zone-basin">Protected Basin</span>;
  }
  if (point.elevationM < -0.15) {
    return <span className="zone-badge zone-intertidal">Exposed Tidal Flat</span>;
  }
  return <span className="zone-badge zone-dry">Dry Land</span>;
};

function formatPop(pop?: number): string | null {
  if (!pop || pop < 1000) return null;
  if (pop >= 1_000_000) return `${(pop / 1_000_000).toFixed(1)}M`;
  return `${Math.round(pop / 1000)}k`;
}

export const InspectorOverlay: React.FC<InspectorOverlayProps> = ({
  dem,
  snapshot,
  hoverPoint,
  pinnedPoint,
  solverMode,
  units,
  onUnitsChange,
  onPinCoords,
  onSelectPlace,
}) => {
  const activePoint = hoverPoint ?? pinnedPoint;
  const isPinnedView = !hoverPoint && pinnedPoint !== null;

  const [query, setQuery] = useState<string>('');
  const [results, setResults] = useState<PlaceSearchResult[]>([]);
  const [searching, setSearching] = useState<boolean>(false);
  const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
  const [noResults, setNoResults] = useState<boolean>(false);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  // Close autocomplete dropdown on outside click
  useEffect(() => {
    const handleDocClick = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleDocClick);
    return () => document.removeEventListener('mousedown', handleDocClick);
  }, []);

  // Cleanup pending search requests on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      searchAbortRef.current?.abort();
    };
  }, []);

  const cancelPendingSearch = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    searchAbortRef.current?.abort();
  };

  const handleQueryChange = (nextValue: string) => {
    setQuery(nextValue);
    cancelPendingSearch();

    const trimmed = nextValue.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      setNoResults(false);
      setDropdownOpen(false);
      return;
    }

    debounceTimerRef.current = window.setTimeout(() => {
      const controller = new AbortController();
      searchAbortRef.current = controller;
      setSearching(true);
      setNoResults(false);

      searchCities(trimmed, controller.signal)
        .then((hits) => {
          if (controller.signal.aborted) return;
          setResults(hits);
          setSearching(false);
          setNoResults(hits.length === 0);
          setDropdownOpen(true);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSearching(false);
          }
        });
    }, 220);
  };

  const pickResult = (place: PlaceSearchResult) => {
    cancelPendingSearch();
    setQuery(place.subtitle ? `${place.name}, ${place.subtitle}` : place.name);
    setSearching(false);
    setNoResults(false);
    setDropdownOpen(false);
    setResults([]);
    onSelectPlace(place);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (results.length > 0) {
      pickResult(results[0]);
      return;
    }
    const trimmed = query.trim();
    if (trimmed.length < 2) return;
    cancelPendingSearch();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setSearching(true);
    try {
      const hits = await searchCities(trimmed, controller.signal);
      if (controller.signal.aborted) return;
      setSearching(false);
      if (hits.length > 0) {
        pickResult(hits[0]);
      } else {
        setNoResults(true);
        setDropdownOpen(true);
      }
    } catch {
      if (!controller.signal.aborted) setSearching(false);
    }
  };

  const landFloodedPct = snapshot?.stats.landFloodedPct ?? 0;
  const floodedLandKm2 = snapshot?.stats.floodedLandKm2 ?? 0;
  const floodedAreaStr =
    units === 'imperial'
      ? `${(floodedLandKm2 * 0.386102).toFixed(floodedLandKm2 > 25 ? 0 : 1)} mi²`
      : `${floodedLandKm2.toFixed(floodedLandKm2 > 25 ? 0 : 1)} km²`;
  const isolatedCells = snapshot?.stats.isolatedBasinCells ?? 0;

  return (
    <>
      {/* Top-left Floating City Search Bar & Compact Flood Summary */}
      <div className="map-search-stack" ref={searchBoxRef}>
        <form className="map-search-form" onSubmit={handleSubmit} role="search">
          <Search size={14} className="search-icon" />
          <input
            id="input-map-city-search"
            type="text"
            value={query}
            onFocus={() => {
              if (results.length > 0 || noResults) setDropdownOpen(true);
            }}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder="Search any coastal city (e.g. Miami, Tokyo, London)…"
            aria-label="Search for any city to explore tides"
            autoComplete="off"
          />
          {searching ? (
            <Loader2 size={14} className="spin-icon" />
          ) : (
            query && (
              <button
                type="button"
                className="clear-search-btn"
                onClick={() => handleQueryChange('')}
                aria-label="Clear search"
              >
                <X size={13} />
              </button>
            )
          )}
        </form>

        {dropdownOpen && (results.length > 0 || noResults) && (
          <div className="map-search-dropdown" role="listbox" aria-label="City search results">
            {noResults ? (
              <div className="search-empty">No matching places found.</div>
            ) : (
              results.map((place) => {
                const popStr = formatPop(place.population);
                return (
                  <button
                    key={place.id}
                    type="button"
                    role="option"
                    className="search-result-row"
                    onClick={() => pickResult(place)}
                  >
                    <MapPin size={13} />
                    <div className="search-result-text">
                      <strong>{place.name}</strong>
                      {place.subtitle && <span>{place.subtitle}</span>}
                    </div>
                    {popStr && <em className="search-result-pop">{popStr}</em>}
                  </button>
                );
              })
            )}
          </div>
        )}

        <div className="map-impact-strip">
          <div className="impact-strip-row">
            <strong className="impact-place-name">{dem.name}</strong>
            <span className="impact-dem-meta">{dem.subtitle}</span>
          </div>
          {dem.hasCoastline ? (
            <div className="impact-strip-metrics">
              <span>
                Flooded{' '}
                <strong className={landFloodedPct > 4 ? 'impact-alert' : ''}>
                  {floodedAreaStr} ({landFloodedPct.toFixed(1)}%)
                </strong>
              </span>
              {solverMode === 'bathtub' && isolatedCells > 0 && (
                <span>
                  Protected <strong>{isolatedCells} cells</strong>
                </span>
              )}
            </div>
          ) : (
            <div className="impact-strip-metrics inland-note">
              Inland view — scroll toward a coastline to see ocean tides
            </div>
          )}
        </div>
      </div>

      {/* Top-right floating street probe inspector */}
      <div className="inspector-card" aria-live="polite">
        <div className="inspector-header">
          <span className="inspector-title">
            {isPinnedView ? <Pin size={13} /> : <Crosshair size={13} />}
            {isPinnedView ? 'Pinned Street Probe' : hoverPoint ? 'Street Probe' : 'Street Inspector'}
          </span>
          <div className="inspector-actions">
            <div className="unit-toggle" role="group" aria-label="Elevation units">
              <button
                id="btn-unit-metric"
                type="button"
                className={units === 'metric' ? 'active' : ''}
                onClick={() => onUnitsChange('metric')}
              >
                m
              </button>
              <button
                id="btn-unit-imperial"
                type="button"
                className={units === 'imperial' ? 'active' : ''}
                onClick={() => onUnitsChange('imperial')}
              >
                ft
              </button>
            </div>
            {pinnedPoint && (
              <button
                id="btn-clear-pin"
                type="button"
                className="ghost-btn"
                onClick={() => onPinCoords(null)}
                title="Unpin street probe"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        {activePoint ? (
          <div className="inspector-body">
            <div className="inspector-meta-row">
              <span className="coords-text">
                {Math.abs(activePoint.lat).toFixed(4)}°{activePoint.lat >= 0 ? 'N' : 'S'},{' '}
                {Math.abs(activePoint.lon).toFixed(4)}°{activePoint.lon >= 0 ? 'E' : 'W'}
              </span>
              <ZoneBadge point={activePoint} />
            </div>

            <div className="inspector-metrics">
              <div className="insp-metric">
                <label>Ground (z)</label>
                <strong>{formatElev(activePoint.elevationM, units)}</strong>
              </div>
              <div className="insp-metric">
                <label>Water (η)</label>
                <strong>
                  {activePoint.depthM > 0.02 ? formatElev(activePoint.waterSurfaceM, units) : '—'}
                </strong>
              </div>
              <div className="insp-metric highlight">
                <label>Depth</label>
                <strong>{formatDepth(activePoint.depthM, units)}</strong>
              </div>
            </div>

            {solverMode === 'hydrodynamic' && (
              <div className="inspector-flow-row">
                <span className="flow-label">Depth-Avg Flow</span>
                {activePoint.depthM > 0.02 && activePoint.flowDirDeg !== null ? (
                  <span className="flow-value">
                    <Navigation
                      size={13}
                      style={{
                        transform: `rotate(${activePoint.flowDirDeg}deg)`,
                        display: 'inline-block',
                      }}
                    />
                    <strong>{formatSpeed(activePoint.flowSpeedMs, units)}</strong>
                    <em>
                      {Math.round(activePoint.flowDirDeg)}° {activePoint.flowCardinal}
                    </em>
                  </span>
                ) : (
                  <span className="flow-value muted">
                    {formatSpeed(0, units)} (slack / dry)
                  </span>
                )}
              </div>
            )}
          </div>
        ) : (
          <p className="inspector-empty">
            Scroll &amp; zoom anywhere along a coast. Hover or click any street to inspect ground
            elevation, flood depth, and tidal currents.
          </p>
        )}
      </div>

      {/* Bottom-left compact street-flood legend */}
      <div className="map-legend" aria-label="Street flood depth legend">
        <div className="legend-row">
          <span className="legend-label">Flood</span>
          <div className="legend-bar flood-bar" />
          <span className="legend-scale">{units === 'imperial' ? '0 → 16 ft+' : '0 → 5 m+'}</span>
        </div>
        <div className="legend-footnote">
          <span className="swatch-flat" /> Exposed tidal flat
          {solverMode === 'bathtub' ? (
            <>
              {' · '}
              <span className="swatch-basin" /> Levee-protected
            </>
          ) : (
            <>
              {' · '}
              <span className="swatch-gauge ocean" /> Ocean ·{' '}
              <span className="swatch-gauge inner" /> Harbor
            </>
          )}
        </div>
      </div>
    </>
  );
};
