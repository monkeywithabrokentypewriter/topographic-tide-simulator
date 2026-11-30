/**
 * Keplerian orbital mechanics for a two-moon (+ optional solar) tidal system.
 *
 * Units:
 * - Time `t` is measured in Earth solar hours from epoch t = 0.
 * - Distances are normalized to Moon 1's semi-major axis (a1 = 1.0 ≈ 384,400 km).
 * - Masses are normalized to Moon 1's mass (M1 = 1.0 ≈ 7.342e22 kg).
 * - Tidal forcing weight scales strictly as M / r(t)^3 relative to Moon 1 at r = 1.
 */

export type OrbitDirection = 1 | -1;

export interface BodyOrbitParams {
  /** Mass relative to Moon 1 (M1 = 1.0) */
  mass: number;
  /** Semi-major axis relative to Moon 1 (a1 = 1.0) */
  semiMajorAxis: number;
  /** Orbital eccentricity e in [0, 0.9) */
  eccentricity: number;
  /** +1 = prograde (same sense as Earth rotation), -1 = retrograde */
  direction: OrbitDirection;
  /** Orbital period in hours (derived from Kepler's 3rd law when omitted) */
  periodHours: number;
  /** Initial mean anomaly at t = 0 in radians */
  initialMeanAnomaly: number;
  /** Longitude of perigee in radians */
  argOfPerigee: number;
  /** Orbital inclination to Earth's equator in radians (drives diurnal inequality) */
  inclinationRad: number;
}

export interface Moon2Config {
  /** Relative mass M2 (0x to 3.0x Moon 1) */
  mass: number;
  /** Relative semi-major axis a2 (0.5x to 2.5x Moon 1) */
  semiMajorAxis: number;
  /** Orbital eccentricity e2 (0.00 to 0.85) */
  eccentricity: number;
  /** +1 prograde, -1 retrograde */
  direction: OrbitDirection;
  /** Initial orbital phase offset in degrees */
  initialPhaseDeg: number;
  /** Orbital tilt in degrees for diurnal asymmetry */
  inclinationDeg: number;
}

export interface OrbitalSystemConfig {
  moon2: Moon2Config;
  /** Include solar tidal forcing (relative M/r^3 ≈ 0.46) */
  includeSun: boolean;
  /** Reference open-ocean semidiurnal amplitude for Moon 1 at r = 1 (meters) */
  moon1BaseAmplitudeM: number;
  /** Site latitude in degrees (drives diurnal vs semidiurnal mixed-tide inequality) */
  siteLatitudeDeg: number;
}

export interface BodyInstantState {
  /** Instantaneous orbital longitude in Earth-centered inertial frame (rad) */
  angleRad: number;
  /** True anomaly nu(t) (rad) */
  trueAnomalyRad: number;
  /** Eccentric anomaly E(t) (rad) */
  eccentricAnomalyRad: number;
  /** Instantaneous radial distance r(t) normalized to a1 */
  distance: number;
  /** Perigee distance a(1 - e) */
  perigee: number;
  /** Apogee distance a(1 + e) */
  apogee: number;
  /** Normalized radial position in [0, 1] where 0 = perigee, 1 = apogee */
  apsideFraction: number;
  /** Declination delta(t) in radians */
  declinationRad: number;
  /** Raw tidal potential weight M / r(t)^3 relative to Moon 1 at r = 1 */
  rawTidalWeight: number;
  /** Effective tidal weight used for physical coastal height mapping */
  effectiveTidalWeight: number;
  /** Orbital period in Earth days */
  periodDays: number;
  /** Angular rate rad/hour (signed by orbit direction) */
  meanMotionRadPerHour: number;
}

export type AlignmentState =
  | 'constructive'
  | 'destructive'
  | 'transitional'
  | 'single-moon';

export interface TwoMoonSystemState {
  timeHours: number;
  /** Earth sidereal rotation angle in radians */
  earthRotationRad: number;
  moon1: BodyInstantState;
  moon2: BodyInstantState;
  sun: BodyInstantState | null;
  /** Signed angular separation (theta2 - theta1) wrapped to [-pi, pi] */
  phaseSeparationRad: number;
  /** cos(2 * (theta2 - theta1)) in [-1, 1]: +1 = aligned bulges, -1 = quadrature */
  bulgeAlignment: number;
  /** Synodic beat period between Moon 1 and Moon 2 tidal bulges (days) */
  beatPeriodDays: number;
  /** Qualitative alignment label */
  alignmentState: AlignmentState;
  /** True if Moon 2 perigee enters or approaches Earth's fluid Roche limit (~0.048 a1) */
  rocheWarning: boolean;
  /** True if raw tidal forcing exceeds the safe coastal terrain ceiling */
  extremeSurgeWarning: boolean;
}

/** Sidereal lunar orbital period in hours (27.321661 days) */
export const MOON1_PERIOD_HOURS = 27.321661 * 24;
/** Earth sidereal rotation period in hours (23.9344696 h) */
export const EARTH_SIDEREAL_DAY_HOURS = 23.9344696;
/** Tropical year in hours */
export const SOLAR_YEAR_HOURS = 365.2422 * 24;
/** Relative solar tidal weight M_sun / r_sun^3 compared to Moon 1 */
export const SUN_BASE_TIDAL_WEIGHT = 0.4605;
/** Fluid Roche limit of Earth in units of Moon 1 semi-major axis (~18,400 km / 384,400 km) */
export const EARTH_ROCHE_LIMIT_A1 = 0.048;

export const DEFAULT_MOON2_CONFIG: Moon2Config = {
  mass: 0.9,
  semiMajorAxis: 1.42,
  eccentricity: 0.28,
  direction: 1,
  initialPhaseDeg: 25,
  inclinationDeg: 24,
};

export const DEFAULT_ORBITAL_SYSTEM: OrbitalSystemConfig = {
  moon2: { ...DEFAULT_MOON2_CONFIG },
  includeSun: false,
  moon1BaseAmplitudeM: 1.65,
  siteLatitudeDeg: 38.0,
};

/** Wrap angle into [-PI, PI] */
export function wrapPi(angle: number): number {
  const twoPi = Math.PI * 2;
  let a = (angle + Math.PI) % twoPi;
  if (a < 0) a += twoPi;
  return a - Math.PI;
}

/**
 * Solve Kepler's equation M = E - e * sin(E) for eccentric anomaly E.
 * Uses Newton-Raphson with a high-eccentricity safe initial guess.
 */
export function solveKepler(meanAnomaly: number, eccentricity: number): number {
  const e = Math.max(0, Math.min(0.95, eccentricity));
  const twoPi = Math.PI * 2;
  let M = meanAnomaly % twoPi;
  if (M < 0) M += twoPi;
  if (M > Math.PI) M -= twoPi;

  if (e < 1e-6) return M;

  // Danby / high-eccentricity safe initial guess
  let E = e < 0.8 ? M + e * Math.sin(M) : Math.sign(M || 1) * Math.PI * 0.85;

  for (let iter = 0; iter < 10; iter++) {
    const sinE = Math.sin(E);
    const cosE = Math.cos(E);
    const f = E - e * sinE - M;
    const fp = 1 - e * cosE;
    const fpp = e * sinE;
    // Halley's method step for fast convergence even at e = 0.85
    const denom = fp - (f * fpp) / (2 * fp);
    const dE = f / (Math.abs(denom) > 1e-12 ? denom : fp);
    E -= dE;
    if (Math.abs(dE) < 1e-10) break;
  }

  return E;
}

/**
 * Softly cap extreme tidal weights above 8.5x Moon 1 so coastal solvers remain
 * numerically stable at extreme close-approach eccentricities (e.g. a=0.5, e=0.85)
 * while remaining 100% exact and linear for normal regimes (W <= 7.0).
 */
export function mapEffectiveTidalWeight(rawWeight: number): number {
  const linearCap = 7.0;
  if (rawWeight <= linearCap) return rawWeight;
  // Smooth logarithmic compression above 7x Moon 1 (still monotonic)
  return linearCap + 3.2 * Math.log1p((rawWeight - linearCap) / 3.2);
}

export function buildMoon1Params(): BodyOrbitParams {
  return {
    mass: 1.0,
    semiMajorAxis: 1.0,
    eccentricity: 0.0549,
    direction: 1,
    periodHours: MOON1_PERIOD_HOURS,
    initialMeanAnomaly: 0.25,
    argOfPerigee: 0.0,
    inclinationRad: (18.3 * Math.PI) / 180,
  };
}

export function buildMoon2Params(cfg: Moon2Config): BodyOrbitParams {
  const a = Math.max(0.25, cfg.semiMajorAxis);
  // Kepler's third law: T2 = T1 * a2^(3/2)
  const periodHours = MOON1_PERIOD_HOURS * Math.pow(a, 1.5);
  return {
    mass: Math.max(0, cfg.mass),
    semiMajorAxis: a,
    eccentricity: Math.max(0, Math.min(0.88, cfg.eccentricity)),
    direction: cfg.direction,
    periodHours,
    initialMeanAnomaly: (cfg.initialPhaseDeg * Math.PI) / 180,
    argOfPerigee: 0.45,
    inclinationRad: (cfg.inclinationDeg * Math.PI) / 180,
  };
}

export function buildSunParams(): BodyOrbitParams {
  return {
    mass: SUN_BASE_TIDAL_WEIGHT,
    semiMajorAxis: 1.0,
    eccentricity: 0.0167,
    direction: 1,
    periodHours: SOLAR_YEAR_HOURS,
    initialMeanAnomaly: 1.1,
    argOfPerigee: 0.0,
    inclinationRad: (23.44 * Math.PI) / 180,
  };
}

/** Evaluate Keplerian orbital state for a single body at time t (hours). */
export function evaluateBodyOrbit(
  params: BodyOrbitParams,
  timeHours: number,
  isSun = false
): BodyInstantState {
  const n = (2 * Math.PI) / params.periodHours;
  const meanAnomaly = params.initialMeanAnomaly + n * timeHours;
  const E = solveKepler(meanAnomaly, params.eccentricity);
  const e = params.eccentricity;

  const sinHalfE = Math.sin(E * 0.5);
  const cosHalfE = Math.cos(E * 0.5);
  const trueAnomalyRad =
    2 * Math.atan2(Math.sqrt(1 + e) * sinHalfE, Math.sqrt(1 - e) * cosHalfE);

  const distance = Math.max(0.02, params.semiMajorAxis * (1 - e * Math.cos(E)));
  const perigee = params.semiMajorAxis * (1 - e);
  const apogee = params.semiMajorAxis * (1 + e);
  const apsideSpan = Math.max(1e-6, apogee - perigee);
  const apsideFraction = Math.max(0, Math.min(1, (distance - perigee) / apsideSpan));

  // Prograde (+1) orbits counterclockwise; retrograde (-1) orbits clockwise
  const angleRad = params.direction * (trueAnomalyRad + params.argOfPerigee);
  const declinationRad = Math.asin(
    Math.max(-1, Math.min(1, Math.sin(params.inclinationRad) * Math.sin(angleRad)))
  );

  // Tidal force scales strictly as M / r^3
  const rawTidalWeight = isSun
    ? params.mass / (distance * distance * distance)
    : params.mass / (distance * distance * distance);

  const effectiveTidalWeight = isSun
    ? rawTidalWeight
    : mapEffectiveTidalWeight(rawTidalWeight);

  return {
    angleRad,
    trueAnomalyRad,
    eccentricAnomalyRad: E,
    distance,
    perigee,
    apogee,
    apsideFraction,
    declinationRad,
    rawTidalWeight,
    effectiveTidalWeight,
    periodDays: params.periodHours / 24,
    meanMotionRadPerHour: params.direction * n,
  };
}

/** Evaluate full Earth + Moon 1 + Moon 2 (+ optional Sun) state at time t (hours). */
export function evaluateOrbitalSystem(
  config: OrbitalSystemConfig,
  timeHours: number
): TwoMoonSystemState {
  const m1Params = buildMoon1Params();
  const m2Params = buildMoon2Params(config.moon2);

  const moon1 = evaluateBodyOrbit(m1Params, timeHours);
  const moon2 = evaluateBodyOrbit(m2Params, timeHours);
  const sun = config.includeSun ? evaluateBodyOrbit(buildSunParams(), timeHours, true) : null;

  const earthRotationRad = (2 * Math.PI * timeHours) / EARTH_SIDEREAL_DAY_HOURS;
  const phaseSeparationRad = wrapPi(moon2.angleRad - moon1.angleRad);
  const bulgeAlignment = Math.cos(2 * phaseSeparationRad);

  // Beat period between semidiurnal tidal bulges: T_beat = pi / |omega2 - omega1|
  const relRate = Math.abs(moon2.meanMotionRadPerHour - moon1.meanMotionRadPerHour);
  const beatPeriodDays = relRate > 1e-6 ? Math.PI / relRate / 24 : 999;

  let alignmentState: AlignmentState;
  if (config.moon2.mass < 0.02) {
    alignmentState = 'single-moon';
  } else if (bulgeAlignment >= 0.55) {
    alignmentState = 'constructive';
  } else if (bulgeAlignment <= -0.55) {
    alignmentState = 'destructive';
  } else {
    alignmentState = 'transitional';
  }

  const rocheWarning =
    config.moon2.mass > 0.01 && moon2.perigee <= EARTH_ROCHE_LIMIT_A1 * 2.2;
  const extremeSurgeWarning = moon2.rawTidalWeight > 7.0;

  return {
    timeHours,
    earthRotationRad,
    moon1,
    moon2,
    sun,
    phaseSeparationRad,
    bulgeAlignment,
    beatPeriodDays,
    alignmentState,
    rocheWarning,
    extremeSurgeWarning,
  };
}
