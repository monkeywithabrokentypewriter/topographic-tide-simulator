import React from 'react';
import {
  Activity,
  AlertTriangle,
  Compass,
  Layers,
  Orbit,
  RotateCcw,
  Sun,
  Waves,
} from 'lucide-react';
import {
  DEFAULT_MOON2_CONFIG,
  type Moon2Config,
  type OrbitalSystemConfig,
  type TwoMoonSystemState,
} from '../physics/orbit.ts';
import type { SolverTelemetry } from '../sim/bathtub.ts';
import type { BasemapStyle } from '../render/StreetMapViewport.tsx';

export type SolverMode = 'bathtub' | 'hydrodynamic';

export interface ControlsPanelProps {
  solverMode: SolverMode;
  onSolverModeChange: (mode: SolverMode) => void;
  telemetry: SolverTelemetry | null;
  hydroBusy: boolean;
  orbitalConfig: OrbitalSystemConfig;
  orbitalState: TwoMoonSystemState;
  onMoon2Change: (patch: Partial<Moon2Config>) => void;
  onBaselineAmpChange: (ampM: number) => void;
  onToggleSun: (includeSun: boolean) => void;
  onResetMoon2: () => void;
  basemap: BasemapStyle;
  onBasemapChange: (style: BasemapStyle) => void;
  waterOpacity: number;
  onWaterOpacityChange: (val: number) => void;
  showLabels: boolean;
  onToggleLabels: () => void;
  showFloodEdge: boolean;
  onToggleFloodEdge: () => void;
  showContours: boolean;
  onToggleContours: () => void;
  showFlowArrows: boolean;
  onToggleFlowArrows: () => void;
}

/** Mini SVG orbital mechanics & tidal bulge interference diagram */
const OrbitalDiagram: React.FC<{
  state: TwoMoonSystemState;
  config: OrbitalSystemConfig;
}> = ({ state, config }) => {
  const cx = 78;
  const cy = 62;
  const maxExtent = Math.max(1.18, config.moon2.semiMajorAxis * (1 + config.moon2.eccentricity));
  const scale = Math.min(34, Math.max(17, 50 / maxExtent));

  const a2 = config.moon2.semiMajorAxis;
  const e2 = config.moon2.eccentricity;
  const dir2 = config.moon2.direction;
  const omega2 = 0.45;
  const pts: string[] = [];
  const segs = 64;
  for (let i = 0; i <= segs; i++) {
    const E = (i / segs) * Math.PI * 2;
    const nu =
      2 *
      Math.atan2(
        Math.sqrt(1 + e2) * Math.sin(E * 0.5),
        Math.sqrt(1 - e2) * Math.cos(E * 0.5)
      );
    const r = Math.min(2.65, a2 * (1 - e2 * Math.cos(E)));
    const ang = dir2 * (nu + omega2);
    const px = cx + Math.cos(ang) * r * scale;
    const py = cy - Math.sin(ang) * r * scale;
    pts.push(`${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`);
  }
  const m2OrbitPath = pts.join(' ') + ' Z';

  const m1x = cx + Math.cos(state.moon1.angleRad) * state.moon1.distance * scale;
  const m1y = cy - Math.sin(state.moon1.angleRad) * state.moon1.distance * scale;

  const r2Vis = Math.min(2.65, state.moon2.distance);
  const m2x = cx + Math.cos(state.moon2.angleRad) * r2Vis * scale;
  const m2y = cy - Math.sin(state.moon2.angleRad) * r2Vis * scale;

  const w1 = state.moon1.effectiveTidalWeight;
  const w2 = state.moon2.effectiveTidalWeight;
  const bx = w1 * Math.cos(2 * state.moon1.angleRad) + w2 * Math.cos(2 * state.moon2.angleRad);
  const by = w1 * Math.sin(2 * state.moon1.angleRad) + w2 * Math.sin(2 * state.moon2.angleRad);
  const bulgeMag = Math.min(1.0, Math.hypot(bx, by) / 2.6);
  const bulgeAngleDeg = (-0.5 * Math.atan2(by, bx) * 180) / Math.PI;

  const alignLabel =
    state.alignmentState === 'constructive'
      ? 'Constructive (Syzygy)'
      : state.alignmentState === 'destructive'
        ? 'Destructive (Quadrature)'
        : state.alignmentState === 'single-moon'
          ? 'Single Moon'
          : 'Transitional Phase';

  return (
    <div className="orbital-card">
      <div className="orbital-viz-row">
        <svg
          viewBox="0 0 172 124"
          className="orbital-svg"
          role="img"
          aria-label="Two-Moon orbital alignment diagram"
        >
          <circle
            cx={cx}
            cy={cy}
            r={scale}
            fill="none"
            stroke="rgba(92, 168, 230, 0.35)"
            strokeWidth="1"
            strokeDasharray="2.5 2.5"
          />

          {config.moon2.mass > 0.01 && (
            <path
              d={m2OrbitPath}
              fill="none"
              stroke="rgba(217, 155, 67, 0.45)"
              strokeWidth="1.2"
            />
          )}

          <ellipse
            cx={cx}
            cy={cy}
            rx={8.5 + bulgeMag * 5.8}
            ry={8.5 - bulgeMag * 2.2}
            transform={`rotate(${bulgeAngleDeg.toFixed(1)} ${cx} ${cy})`}
            fill="rgba(43, 182, 168, 0.25)"
            stroke="rgba(43, 182, 168, 0.85)"
            strokeWidth="1"
          />

          <circle cx={cx} cy={cy} r={6.2} fill="#1d4460" stroke="#7cb6d9" strokeWidth="1" />
          <line
            x1={cx}
            y1={cy}
            x2={cx + Math.cos(state.earthRotationRad) * 6.0}
            y2={cy - Math.sin(state.earthRotationRad) * 6.0}
            stroke="#e6edf3"
            strokeWidth="1.4"
            strokeLinecap="round"
          />

          <line
            x1={cx}
            y1={cy}
            x2={m1x}
            y2={m1y}
            stroke="rgba(92, 168, 230, 0.28)"
            strokeWidth="0.9"
          />
          {config.moon2.mass > 0.01 && (
            <line
              x1={cx}
              y1={cy}
              x2={m2x}
              y2={m2y}
              stroke="rgba(217, 155, 67, 0.35)"
              strokeWidth="0.9"
            />
          )}

          <circle cx={m1x} cy={m1y} r={3.6} fill="#5ca8e6" stroke="#0c131a" strokeWidth="0.8" />
          <text x={m1x + 5} y={m1y - 3} fill="#8cc5f2" fontSize="7.5" fontFamily="IBM Plex Mono">
            M1
          </text>

          {config.moon2.mass > 0.01 && (
            <>
              <circle
                cx={m2x}
                cy={m2y}
                r={Math.min(5.6, Math.max(2.6, 2.5 + config.moon2.mass * 1.1))}
                fill="#d99b43"
                stroke="#0c131a"
                strokeWidth="0.8"
              />
              <text x={m2x + 6} y={m2y + 3} fill="#ecc07b" fontSize="7.5" fontFamily="IBM Plex Mono">
                M2
              </text>
            </>
          )}
        </svg>

        <div className="orbital-readouts">
          <div className={`alignment-badge alignment-${state.alignmentState}`}>{alignLabel}</div>
          <div className="metric-kv">
            <span>r₂(t)</span>
            <strong>{state.moon2.distance.toFixed(2)} a₁</strong>
          </div>
          <div className="metric-kv">
            <span>M₂ / r₂³</span>
            <strong>
              {state.moon2.rawTidalWeight >= 100
                ? state.moon2.rawTidalWeight.toFixed(0)
                : state.moon2.rawTidalWeight.toFixed(2)}
              ×
            </strong>
          </div>
          <div className="metric-kv">
            <span>Beat T</span>
            <strong>
              {state.beatPeriodDays > 200 ? '—' : `${state.beatPeriodDays.toFixed(1)} d`}
            </strong>
          </div>
          <div className="metric-kv">
            <span>Perigee–Apo</span>
            <strong>
              {state.moon2.perigee.toFixed(2)}–{state.moon2.apogee.toFixed(2)}
            </strong>
          </div>
        </div>
      </div>

      {(state.rocheWarning || state.extremeSurgeWarning) && (
        <div className="physics-warning">
          <AlertTriangle size={13} />
          <span>
            {state.rocheWarning
              ? 'Perigee approaches Earth’s Roche limit — extreme tidal forcing softly bounded for solver stability.'
              : `Raw M₂/r₂³ = ${state.moon2.rawTidalWeight.toFixed(1)}× Moon 1 — mega-tide regime active.`}
          </span>
        </div>
      )}
    </div>
  );
};

export const ControlsPanel: React.FC<ControlsPanelProps> = ({
  solverMode,
  onSolverModeChange,
  telemetry,
  hydroBusy,
  orbitalConfig,
  orbitalState,
  onMoon2Change,
  onBaselineAmpChange,
  onToggleSun,
  onResetMoon2,
  basemap,
  onBasemapChange,
  waterOpacity,
  onWaterOpacityChange,
  showLabels,
  onToggleLabels,
  showFloodEdge,
  onToggleFloodEdge,
  showContours,
  onToggleContours,
  showFlowArrows,
  onToggleFlowArrows,
}) => {
  const m2 = orbitalConfig.moon2;

  const isDefaultMoon2 =
    Math.abs(m2.mass - DEFAULT_MOON2_CONFIG.mass) < 0.005 &&
    Math.abs(m2.semiMajorAxis - DEFAULT_MOON2_CONFIG.semiMajorAxis) < 0.005 &&
    Math.abs(m2.eccentricity - DEFAULT_MOON2_CONFIG.eccentricity) < 0.005 &&
    m2.direction === DEFAULT_MOON2_CONFIG.direction;

  return (
    <aside className="controls-panel" aria-label="Simulation controls">
      <header className="panel-header">
        <div>
          <p className="panel-kicker">2D Coastal Street Inundation</p>
          <h1 className="panel-title">Two-Moon Tide Simulator</h1>
        </div>
      </header>

      <div className="panel-scroll">
        {/* 1. SOLVER MODE SWITCH & TELEMETRY */}
        <section className="control-section" aria-labelledby="solver-heading">
          <div className="section-header">
            <h2 id="solver-heading">
              <Waves size={14} /> Solver Mode
            </h2>
            <span className={`status-tag ${hydroBusy ? 'status-warming' : 'status-ready'}`}>
              {solverMode === 'bathtub'
                ? 'Equilibrium'
                : hydroBusy
                  ? 'Integrating…'
                  : 'Worker Live'}
            </span>
          </div>

          <div className="segmented-control" role="tablist" aria-label="Tide solver mode">
            <button
              id="btn-solver-bathtub"
              type="button"
              role="tab"
              aria-selected={solverMode === 'bathtub'}
              className={solverMode === 'bathtub' ? 'active' : ''}
              onClick={() => onSolverModeChange('bathtub')}
            >
              <span>Bathtub</span>
              <small>Connected Flood Fill</small>
            </button>
            <button
              id="btn-solver-hydrodynamic"
              type="button"
              role="tab"
              aria-selected={solverMode === 'hydrodynamic'}
              className={solverMode === 'hydrodynamic' ? 'active' : ''}
              onClick={() => onSolverModeChange('hydrodynamic')}
            >
              <span>Hydrodynamic</span>
              <small>2D Shallow Water</small>
            </button>
          </div>

          {telemetry && (
            <div className="telemetry-grid">
              <div className="telemetry-cell">
                <label>Grid</label>
                <span>
                  {telemetry.gridWidth}×{telemetry.gridHeight}
                </span>
              </div>
              <div className="telemetry-cell">
                <label>Time Step dt</label>
                <span>
                  {solverMode === 'bathtub' ? 'Static (0 s)' : `${telemetry.dtSeconds.toFixed(1)} s`}
                </span>
              </div>
              <div className="telemetry-cell">
                <label>{solverMode === 'bathtub' ? 'Protected Basin' : 'Harbor Lag'}</label>
                <span>
                  {solverMode === 'bathtub'
                    ? `${telemetry.isolatedBasinCells} cells`
                    : `${telemetry.lagMinutes >= 0 ? '+' : ''}${Math.round(telemetry.lagMinutes)} min`}
                </span>
              </div>
              <div className="telemetry-cell">
                <label>{solverMode === 'bathtub' ? 'Land Flooded' : 'Peak Current'}</label>
                <span>
                  {solverMode === 'bathtub'
                    ? `${telemetry.landFloodedPct.toFixed(1)}%`
                    : `${telemetry.maxSpeedMs.toFixed(2)} m/s`}
                </span>
              </div>
            </div>
          )}

          {telemetry && solverMode === 'hydrodynamic' && (
            <div className="lag-strip">
              <Activity size={13} />
              <span>
                Ocean{' '}
                <strong>
                  {telemetry.oceanLevelM >= 0 ? '+' : ''}
                  {telemetry.oceanLevelM.toFixed(2)} m
                </strong>
                {' → '}Harbor{' '}
                <strong>
                  {telemetry.innerProbeLevelM >= 0 ? '+' : ''}
                  {telemetry.innerProbeLevelM.toFixed(2)} m
                </strong>{' '}
                (Δ {telemetry.headDifferenceM >= 0 ? '+' : ''}
                {telemetry.headDifferenceM.toFixed(2)} m)
              </span>
            </div>
          )}
        </section>

        {/* 2. SECOND MOON ORBITAL PARAMETERS */}
        <section className="control-section" aria-labelledby="moon2-heading">
          <div className="section-header">
            <h2 id="moon2-heading">
              <Orbit size={14} /> Second Moon (M₂)
            </h2>
            <button
              id="btn-reset-moon2"
              type="button"
              className="ghost-btn"
              disabled={isDefaultMoon2}
              onClick={onResetMoon2}
              title="Reset Moon 2 to default parameters"
            >
              <RotateCcw size={12} /> Reset
            </button>
          </div>

          <OrbitalDiagram state={orbitalState} config={orbitalConfig} />

          <div className="slider-group">
            <div className="slider-label-row">
              <label htmlFor="slider-m2-mass">Mass (M₂ / M₁)</label>
              <output htmlFor="slider-m2-mass">{m2.mass.toFixed(2)}×</output>
            </div>
            <input
              id="slider-m2-mass"
              type="range"
              min={0}
              max={3.0}
              step={0.05}
              value={m2.mass}
              onChange={(e) => onMoon2Change({ mass: parseFloat(e.target.value) })}
            />
          </div>

          <div className="slider-group">
            <div className="slider-label-row">
              <label htmlFor="slider-m2-distance">
                Orbit Distance (a₂)
                <em className="sub-note"> · T = {orbitalState.moon2.periodDays.toFixed(1)} d</em>
              </label>
              <output htmlFor="slider-m2-distance">{m2.semiMajorAxis.toFixed(2)} a₁</output>
            </div>
            <input
              id="slider-m2-distance"
              type="range"
              min={0.5}
              max={2.5}
              step={0.02}
              value={m2.semiMajorAxis}
              onChange={(e) => onMoon2Change({ semiMajorAxis: parseFloat(e.target.value) })}
            />
          </div>

          <div className="slider-group">
            <div className="slider-label-row">
              <label htmlFor="slider-m2-ecc">
                Eccentricity (e₂)
                <em className="sub-note">
                  {' '}
                  · {((orbitalState.moon2.apogee / orbitalState.moon2.perigee) ** 3).toFixed(1)}× force swing
                </em>
              </label>
              <output htmlFor="slider-m2-ecc">{m2.eccentricity.toFixed(2)}</output>
            </div>
            <input
              id="slider-m2-ecc"
              type="range"
              min={0}
              max={0.85}
              step={0.01}
              value={m2.eccentricity}
              onChange={(e) => onMoon2Change({ eccentricity: parseFloat(e.target.value) })}
            />
          </div>

          <div className="direction-row">
            <span className="row-label">Orbit Direction</span>
            <div className="mini-segmented">
              <button
                id="btn-dir-prograde"
                type="button"
                className={m2.direction === 1 ? 'active' : ''}
                onClick={() => onMoon2Change({ direction: 1 })}
              >
                Prograde (+1)
              </button>
              <button
                id="btn-dir-retrograde"
                type="button"
                className={m2.direction === -1 ? 'active' : ''}
                onClick={() => onMoon2Change({ direction: -1 })}
              >
                Retrograde (−1)
              </button>
            </div>
          </div>

          <div className="slider-group compact">
            <div className="slider-label-row">
              <label htmlFor="slider-m1-baseline">
                Local M₁ Tide Baseline
                <em className="sub-note"> · Lat {Math.abs(orbitalConfig.siteLatitudeDeg).toFixed(1)}°</em>
              </label>
              <output htmlFor="slider-m1-baseline">
                ±{orbitalConfig.moon1BaseAmplitudeM.toFixed(2)} m
              </output>
            </div>
            <input
              id="slider-m1-baseline"
              type="range"
              min={0.25}
              max={4.0}
              step={0.05}
              value={orbitalConfig.moon1BaseAmplitudeM}
              onChange={(e) => onBaselineAmpChange(parseFloat(e.target.value))}
            />
          </div>

          <label className="checkbox-row" htmlFor="chk-solar-forcing">
            <input
              id="chk-solar-forcing"
              type="checkbox"
              checked={orbitalConfig.includeSun}
              onChange={(e) => onToggleSun(e.target.checked)}
            />
            <Sun size={13} />
            <span>Include Solar Tidal Forcing (0.46× M₁)</span>
          </label>
        </section>

        {/* 3. 2D STREET MAP DISPLAY CONTROLS */}
        <section className="control-section" aria-labelledby="map-display-heading">
          <div className="section-header">
            <h2 id="map-display-heading">
              <Layers size={14} /> Street Map Layers
            </h2>
          </div>

          <div className="mini-segmented three-col" role="group" aria-label="Street map basemap style">
            <button
              id="btn-basemap-light"
              type="button"
              className={basemap === 'light' ? 'active' : ''}
              onClick={() => onBasemapChange('light')}
            >
              Light Streets
            </button>
            <button
              id="btn-basemap-dark"
              type="button"
              className={basemap === 'dark' ? 'active' : ''}
              onClick={() => onBasemapChange('dark')}
            >
              Dark Streets
            </button>
            <button
              id="btn-basemap-satellite"
              type="button"
              className={basemap === 'satellite' ? 'active' : ''}
              onClick={() => onBasemapChange('satellite')}
            >
              Satellite
            </button>
          </div>

          <div className="slider-group compact">
            <div className="slider-label-row">
              <label htmlFor="slider-water-opacity">Flood Overlay Opacity</label>
              <output htmlFor="slider-water-opacity">{Math.round(waterOpacity * 100)}%</output>
            </div>
            <input
              id="slider-water-opacity"
              type="range"
              min={0.25}
              max={0.95}
              step={0.05}
              value={waterOpacity}
              onChange={(e) => onWaterOpacityChange(parseFloat(e.target.value))}
            />
          </div>

          <div className="layer-chips">
            <button
              id="btn-layer-labels"
              type="button"
              className={`chip-toggle ${showLabels ? 'active' : ''}`}
              onClick={onToggleLabels}
            >
              Street Labels
            </button>
            <button
              id="btn-layer-edge"
              type="button"
              className={`chip-toggle ${showFloodEdge ? 'active' : ''}`}
              onClick={onToggleFloodEdge}
            >
              Flood Edge
            </button>
            <button
              id="btn-layer-contours"
              type="button"
              className={`chip-toggle ${showContours ? 'active' : ''}`}
              onClick={onToggleContours}
            >
              Contours
            </button>
            <button
              id="btn-layer-flow"
              type="button"
              className={`chip-toggle ${showFlowArrows && solverMode === 'hydrodynamic' ? 'active' : ''}`}
              disabled={solverMode !== 'hydrodynamic'}
              onClick={onToggleFlowArrows}
              title={
                solverMode === 'hydrodynamic'
                  ? 'Toggle hydrodynamic current velocity arrows'
                  : 'Switch to Hydrodynamic mode to view flow vectors'
              }
            >
              <Compass size={12} /> Flow Vectors
            </button>
          </div>
        </section>

        <footer className="panel-disclaimer">
          Educational &amp; exploratory simulation using public USGS/SRTM Terrarium elevation
          tiles. Does not model seawalls, storm drains, or official charts — not for navigation or
          flood-safety planning.
        </footer>
      </div>
    </aside>
  );
};
