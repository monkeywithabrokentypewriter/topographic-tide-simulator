import React, { useMemo } from 'react';
import {
  AlertTriangle,
  Layers,
  Orbit,
  RotateCcw,
  Sun,
} from 'lucide-react';
import {
  buildMoon1Params,
  buildMoon2Params,
  DEFAULT_MOON2_CONFIG,
  sampleOrbit3D,
  type Moon2Config,
  type OrbitalSystemConfig,
  type TwoMoonSystemState,
} from '../physics/orbit.ts';
import type { BasemapStyle } from '../render/StreetMapViewport.tsx';

export interface ControlsPanelProps {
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
}

interface ProjectedPt {
  sx: number;
  sy: number;
  depth: number;
}

const CAM_BETA_RAD = (26 * Math.PI) / 180;
const CAM_GAMMA_RAD = (-26 * Math.PI) / 180;
const SIN_B = Math.sin(CAM_BETA_RAD);
const COS_B = Math.cos(CAM_BETA_RAD);
const SIN_G = Math.sin(CAM_GAMMA_RAD);
const COS_G = Math.cos(CAM_GAMMA_RAD);

function project3D(
  x: number,
  y: number,
  z: number,
  cx: number,
  cy: number,
  scale: number
): ProjectedPt {
  const x1 = x * COS_G - y * SIN_G;
  const y1 = x * SIN_G + y * COS_G;
  return {
    sx: cx + x1 * scale,
    sy: cy - (y1 * SIN_B + z * COS_B) * scale,
    depth: -y1 * COS_B + z * SIN_B,
  };
}

/** Split a closed 3D polyline into front (depth >= 0) and back (depth < 0) SVG path strings */
function splitOrbitPaths(pts: ProjectedPt[]): { back: string; front: string } {
  const backSegs: string[] = [];
  const frontSegs: string[] = [];

  let curBack = '';
  let curFront = '';

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const coord = `${p.sx.toFixed(1)},${p.sy.toFixed(1)}`;
    if (p.depth >= 0) {
      if (curBack) {
        // Connect smoothly at the depth=0 transition
        curBack += ` L${coord}`;
        backSegs.push(curBack);
        curBack = '';
      }
      curFront = curFront ? `${curFront} L${coord}` : `M${coord}`;
    } else {
      if (curFront) {
        curFront += ` L${coord}`;
        frontSegs.push(curFront);
        curFront = '';
      }
      curBack = curBack ? `${curBack} L${coord}` : `M${coord}`;
    }
  }

  if (curBack) backSegs.push(curBack);
  if (curFront) frontSegs.push(curFront);

  return {
    back: backSegs.join(' '),
    front: frontSegs.join(' '),
  };
}

function inclinationClassLabel(deg: number): string {
  if (deg <= 5) return 'Equatorial';
  if (deg <= 30) return 'Low Incl.';
  if (deg <= 65) return 'Inclined';
  if (deg < 88) return 'High Incl.';
  return 'Polar';
}

function latitudeBandLabel(latDeg: number): string {
  const a = Math.abs(latDeg);
  if (a < 20) return 'Low-Lat';
  if (a < 55) return 'Mid-Lat';
  return 'High-Lat';
}

/** 3D oblique SVG orbital mechanics & tidal bulge interference diagram */
const OrbitalDiagram: React.FC<{
  state: TwoMoonSystemState;
  config: OrbitalSystemConfig;
}> = ({ state, config }) => {
  const cx = 82;
  const cy = 64;
  const maxExtent = Math.max(1.18, config.moon2.semiMajorAxis * (1 + config.moon2.eccentricity));
  const scale = Math.min(35, Math.max(17, 50 / maxExtent));

  const { m1Paths, m2Paths, eqFrontPath } = useMemo(() => {
    const m1Raw = sampleOrbit3D(buildMoon1Params(), 72, 2.65);
    const m2Raw = sampleOrbit3D(buildMoon2Params(config.moon2), 72, 2.65);
    const m1Proj = m1Raw.map((p) => project3D(p.x, p.y, p.z, cx, cy, scale));
    const m2Proj = m2Raw.map((p) => project3D(p.x, p.y, p.z, cx, cy, scale));

    // Earth front equator arc (radius 6.6px in screen space)
    const eqPts: string[] = [];
    const earthR = 6.6;
    for (let k = 0; k <= 24; k++) {
      const ang = (k / 24) * Math.PI * 2;
      const p = project3D(Math.cos(ang), Math.sin(ang), 0, cx, cy, earthR);
      if (p.depth >= 0) {
        eqPts.push(`${eqPts.length === 0 ? 'M' : 'L'}${p.sx.toFixed(1)},${p.sy.toFixed(1)}`);
      }
    }

    return {
      m1Paths: splitOrbitPaths(m1Proj),
      m2Paths: splitOrbitPaths(m2Proj),
      eqFrontPath: eqPts.join(' '),
    };
  }, [config.moon2, scale]);

  const m1R = Math.min(2.65, state.moon1.distance);
  const m1Pt = project3D(
    state.moon1.unitX * m1R,
    state.moon1.unitY * m1R,
    state.moon1.unitZ * m1R,
    cx,
    cy,
    scale
  );

  const m2R = Math.min(2.65, state.moon2.distance);
  const m2Pt = project3D(
    state.moon2.unitX * m2R,
    state.moon2.unitY * m2R,
    state.moon2.unitZ * m2R,
    cx,
    cy,
    scale
  );

  // Project Earth's North/South polar axis
  const poleLen = 14.5;
  const northPole = project3D(0, 0, 1, cx, cy, poleLen);
  const southPole = project3D(0, 0, -1, cx, cy, poleLen);

  // Project combined 3D tidal bulge onto the screen plane using the 2x2 projected tidal tensor
  const m1ScreenDir = project3D(state.moon1.unitX, state.moon1.unitY, state.moon1.unitZ, 0, 0, 1);
  const m2ScreenDir = project3D(state.moon2.unitX, state.moon2.unitY, state.moon2.unitZ, 0, 0, 1);
  const w1 = state.moon1.effectiveTidalWeight;
  const w2 = config.moon2.mass > 0.01 ? state.moon2.effectiveTidalWeight : 0;

  const txx =
    w1 * (m1ScreenDir.sx * m1ScreenDir.sx - m1ScreenDir.sy * m1ScreenDir.sy) +
    w2 * (m2ScreenDir.sx * m2ScreenDir.sx - m2ScreenDir.sy * m2ScreenDir.sy);
  const txy =
    w1 * (2 * m1ScreenDir.sx * m1ScreenDir.sy) +
    w2 * (2 * m2ScreenDir.sx * m2ScreenDir.sy);
  const bulgeMag = Math.min(1.0, Math.hypot(txx, txy) / 2.4);
  const bulgeAngleDeg = (0.5 * Math.atan2(txy, txx) * 180) / Math.PI;

  const alignLabel =
    state.alignmentState === 'constructive'
      ? 'Constructive (Syzygy)'
      : state.alignmentState === 'destructive'
        ? 'Destructive (Orthogonal)'
        : state.alignmentState === 'single-moon'
          ? 'Single Moon'
          : 'Transitional Phase';

  const m2DecDeg = (state.moon2.declinationRad * 180) / Math.PI;
  const m2DecLabel =
    Math.abs(m2DecDeg) < 0.5
      ? '0° Eq'
      : `${Math.abs(m2DecDeg).toFixed(0)}° ${m2DecDeg >= 0 ? 'N' : 'S'}`;

  const renderMoon1 = (isFront: boolean) => {
    const r = isFront ? 3.7 : 3.1;
    const opacity = isFront ? 1 : 0.68;
    return (
      <g opacity={opacity}>
        <line
          x1={cx}
          y1={cy}
          x2={m1Pt.sx}
          y2={m1Pt.sy}
          stroke="rgba(92, 168, 230, 0.28)"
          strokeWidth="0.85"
        />
        <circle cx={m1Pt.sx} cy={m1Pt.sy} r={r} fill="#5ca8e6" stroke="#0c131a" strokeWidth="0.8" />
        <text
          x={m1Pt.sx + 5}
          y={m1Pt.sy - 3}
          fill="#8cc5f2"
          fontSize="7.5"
          fontFamily="IBM Plex Mono"
        >
          M1
        </text>
      </g>
    );
  };

  const renderMoon2 = (isFront: boolean) => {
    if (config.moon2.mass <= 0.01) return null;
    const baseR = Math.min(5.5, Math.max(2.7, 2.5 + config.moon2.mass * 1.05));
    const r = isFront ? baseR : baseR * 0.85;
    const opacity = isFront ? 1 : 0.68;
    return (
      <g opacity={opacity}>
        <line
          x1={cx}
          y1={cy}
          x2={m2Pt.sx}
          y2={m2Pt.sy}
          stroke="rgba(217, 155, 67, 0.36)"
          strokeWidth="0.85"
        />
        <circle cx={m2Pt.sx} cy={m2Pt.sy} r={r} fill="#d99b43" stroke="#0c131a" strokeWidth="0.8" />
        <text
          x={m2Pt.sx + 6}
          y={m2Pt.sy + 3}
          fill="#ecc07b"
          fontSize="7.5"
          fontFamily="IBM Plex Mono"
        >
          M2
        </text>
      </g>
    );
  };

  return (
    <div className="orbital-card">
      <div className="orbital-viz-row">
        <svg
          viewBox="0 0 172 128"
          className="orbital-svg"
          role="img"
          aria-label="3D two-moon orbital inclination and tidal bulge diagram"
        >
          {/* Back orbital arcs (behind Earth) */}
          {m1Paths.back && (
            <path
              d={m1Paths.back}
              fill="none"
              stroke="rgba(92, 168, 230, 0.24)"
              strokeWidth="1"
              strokeDasharray="2.5 2.5"
            />
          )}
          {config.moon2.mass > 0.01 && m2Paths.back && (
            <path
              d={m2Paths.back}
              fill="none"
              stroke="rgba(217, 155, 67, 0.28)"
              strokeWidth="1.1"
              strokeDasharray="2.5 2.5"
            />
          )}

          {/* Moons behind Earth */}
          {m1Pt.depth < 0 && renderMoon1(false)}
          {m2Pt.depth < 0 && renderMoon2(false)}

          {/* Earth polar spin axis */}
          <line
            x1={southPole.sx}
            y1={southPole.sy}
            x2={northPole.sx}
            y2={northPole.sy}
            stroke="rgba(162, 198, 224, 0.38)"
            strokeWidth="0.9"
            strokeDasharray="2 2"
          />
          <text
            x={northPole.sx + 2.5}
            y={northPole.sy + 1}
            fill="rgba(162, 198, 224, 0.65)"
            fontSize="6.5"
            fontFamily="IBM Plex Mono"
          >
            N
          </text>

          {/* 3D-projected equilibrium tidal bulge */}
          <ellipse
            cx={cx}
            cy={cy}
            rx={8.8 + bulgeMag * 5.8}
            ry={8.8 - bulgeMag * 2.1}
            transform={`rotate(${bulgeAngleDeg.toFixed(1)} ${cx} ${cy})`}
            fill="rgba(43, 182, 168, 0.24)"
            stroke="rgba(43, 182, 168, 0.82)"
            strokeWidth="1"
          />

          {/* Earth globe + subtle tilted equator line */}
          <circle cx={cx} cy={cy} r={6.6} fill="#1d4460" stroke="#7cb6d9" strokeWidth="1" />
          {eqFrontPath && (
            <path
              d={eqFrontPath}
              fill="none"
              stroke="rgba(162, 214, 245, 0.48)"
              strokeWidth="0.75"
            />
          )}

          {/* Front orbital arcs (in front of Earth) */}
          {m1Paths.front && (
            <path
              d={m1Paths.front}
              fill="none"
              stroke="rgba(92, 168, 230, 0.5)"
              strokeWidth="1.05"
            />
          )}
          {config.moon2.mass > 0.01 && m2Paths.front && (
            <path
              d={m2Paths.front}
              fill="none"
              stroke="rgba(217, 155, 67, 0.68)"
              strokeWidth="1.3"
            />
          )}

          {/* Moons in front of Earth */}
          {m1Pt.depth >= 0 && renderMoon1(true)}
          {m2Pt.depth >= 0 && renderMoon2(true)}
        </svg>

        <div className="orbital-readouts">
          <div className={`alignment-badge alignment-${state.alignmentState}`}>{alignLabel}</div>
          <div className="metric-kv">
            <span>r₂(t)</span>
            <strong>{state.moon2.distance.toFixed(2)} a₁</strong>
          </div>
          <div className="metric-kv">
            <span>Decl. δ₂</span>
            <strong>{m2DecLabel}</strong>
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
        </div>
      </div>

      {(state.rocheWarning || state.extremeSurgeWarning) && (
        <div className="physics-warning">
          <AlertTriangle size={13} />
          <span>
            {state.rocheWarning
              ? 'Perigee approaches Earth’s Roche limit — extreme tidal forcing softly bounded.'
              : `Raw M₂/r₂³ = ${state.moon2.rawTidalWeight.toFixed(1)}× Moon 1 — mega-tide regime active.`}
          </span>
        </div>
      )}
    </div>
  );
};

export const ControlsPanel: React.FC<ControlsPanelProps> = ({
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
}) => {
  const m2 = orbitalConfig.moon2;
  const isPolar = m2.inclinationDeg >= 89.5;

  const isDefaultMoon2 =
    Math.abs(m2.mass - DEFAULT_MOON2_CONFIG.mass) < 0.005 &&
    Math.abs(m2.semiMajorAxis - DEFAULT_MOON2_CONFIG.semiMajorAxis) < 0.005 &&
    Math.abs(m2.eccentricity - DEFAULT_MOON2_CONFIG.eccentricity) < 0.005 &&
    Math.abs(m2.inclinationDeg - DEFAULT_MOON2_CONFIG.inclinationDeg) < 0.5 &&
    m2.direction === DEFAULT_MOON2_CONFIG.direction;

  const siteLat = orbitalConfig.siteLatitudeDeg;
  const latStr = `${Math.abs(siteLat).toFixed(1)}°${siteLat >= 0 ? 'N' : 'S'}`;

  return (
    <aside className="controls-panel" aria-label="Simulation controls">
      <header className="panel-header">
        <div>
          <p className="panel-kicker">2D Coastal Street Inundation</p>
          <h1 className="panel-title">Two-Moon Tide Simulator</h1>
        </div>
      </header>

      <div className="panel-scroll">
        {/* 1. SECOND MOON ORBITAL PARAMETERS */}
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

          <div className="slider-group">
            <div className="slider-label-row">
              <label htmlFor="slider-m2-inc">
                Inclination (i₂)
                <em className="sub-note"> · {inclinationClassLabel(m2.inclinationDeg)}</em>
              </label>
              <output htmlFor="slider-m2-inc">{Math.round(m2.inclinationDeg)}°</output>
            </div>
            <input
              id="slider-m2-inc"
              type="range"
              min={0}
              max={90}
              step={1}
              value={m2.inclinationDeg}
              onChange={(e) => onMoon2Change({ inclinationDeg: parseFloat(e.target.value) })}
            />
          </div>

          <div className="direction-row">
            <span className="row-label">
              Orbit Direction
              {isPolar && <em className="sub-note"> · Polar</em>}
            </span>
            <div
              className={`mini-segmented ${isPolar ? 'is-disabled' : ''}`}
              title={
                isPolar
                  ? 'Prograde and retrograde coincide at 90° polar inclination'
                  : 'Set equatorial orbital sense'
              }
            >
              <button
                id="btn-dir-prograde"
                type="button"
                disabled={isPolar}
                className={!isPolar && m2.direction === 1 ? 'active' : ''}
                onClick={() => onMoon2Change({ direction: 1 })}
              >
                Prograde (+1)
              </button>
              <button
                id="btn-dir-retrograde"
                type="button"
                disabled={isPolar}
                className={!isPolar && m2.direction === -1 ? 'active' : ''}
                onClick={() => onMoon2Change({ direction: -1 })}
              >
                Retrograde (−1)
              </button>
            </div>
          </div>

          <div className="slider-group compact">
            <div className="slider-label-row">
              <label htmlFor="slider-m1-baseline">
                Equatorial M₁ Baseline
                <em className="sub-note">
                  {' '}
                  · {latStr} ({latitudeBandLabel(siteLat)})
                </em>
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

        {/* 2. 2D STREET MAP DISPLAY CONTROLS */}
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
