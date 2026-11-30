import {
  evaluateOrbitalSystem,
  type OrbitalSystemConfig,
  type TwoMoonSystemState,
} from './orbit.ts';

export type TideRegimeId =
  | 'peak-high'
  | 'extreme-low'
  | 'cancellation'
  | 'asymmetric';

export interface TideSample {
  timeHours: number;
  /** Total equilibrium tide height at reference coast (meters relative to MSL) */
  tideM: number;
  /** Theoretical unclamped equilibrium tide (meters) */
  rawTideM: number;
  /** Individual body contributions (meters) */
  moon1M: number;
  moon2M: number;
  sunM: number;
  /** Bulge alignment cos(2 * deltaTheta) in [-1, 1] */
  bulgeAlignment: number;
  /** Moon 2 radial distance r2 / a1 */
  moon2Distance: number;
}

export interface TideRegimeMarker {
  id: TideRegimeId;
  label: string;
  shortLabel: string;
  description: string;
  timeHours: number;
  tideM: number;
  /** Local 24h range (high - low) around this marker */
  localRangeM: number;
  /** Consecutive high/low inequality score (meters) */
  asymmetryM: number;
  bulgeAlignment: number;
}

export interface TideCycleScan {
  windowHours: number;
  sampleStepHours: number;
  samples: TideSample[];
  minTideM: number;
  maxTideM: number;
  meanRangeM: number;
  markers: Record<TideRegimeId, TideRegimeMarker>;
  markerList: TideRegimeMarker[];
}

/**
 * Compute single-body equilibrium tidal elevation contribution (meters)
 * from hour angle H, declination delta, site latitude phi, tidal potential weight W = M / r^3,
 * and orbital time-mean zonal potential <W * (3 sin^2(delta) - 1)>.
 *
 * Uses the complete degree-2 Laplace equilibrium tide spherical harmonic expansion,
 * normalized so A0 is the equatorial semidiurnal amplitude at delta = 0, W = 1:
 *   h_k = A0 * [ W * cos^2(phi) * cos^2(delta) * cos(2H)
 *              + W * sin(2 phi) * sin(2 delta) * cos(H)
 *              + (1/3) * (3 sin^2(phi) - 1) * (W * (3 sin^2(delta) - 1) - zonalMean) ]
 */
function bodyTideContribution(
  weight: number,
  zonalMean: number,
  hourAngleRad: number,
  declinationRad: number,
  baseAmplitudeM: number,
  cos2Lat: number,
  sin2Lat: number,
  zonalLatFactor: number
): number {
  const cosDec = Math.cos(declinationRad);
  const sinDec = Math.sin(declinationRad);
  const semidiurnal = weight * cos2Lat * cosDec * cosDec * Math.cos(2 * hourAngleRad);
  const diurnal = weight * sin2Lat * Math.sin(2 * declinationRad) * Math.cos(hourAngleRad);
  const zonal = zonalLatFactor * (weight * (3 * sinDec * sinDec - 1) - zonalMean);
  return baseAmplitudeM * (semidiurnal + diurnal + zonal);
}

/**
 * Evaluate spatially varying tidal forcing h_tide(xNorm, yNorm, t).
 *
 * @param config Orbital system parameters
 * @param timeHours Simulation time in hours
 * @param xNorm Normalized west-to-east coordinate in [0, 1]
 * @param yNorm Normalized south-to-north coordinate in [0, 1]
 * @param precomputedState Optional pre-evaluated orbital state for fast grid loops
 */
export function evaluateTideHeight(
  config: OrbitalSystemConfig,
  timeHours: number,
  xNorm = 0.5,
  yNorm = 0.5,
  precomputedState?: TwoMoonSystemState
): {
  tideM: number;
  rawTideM: number;
  moon1M: number;
  moon2M: number;
  sunM: number;
  state: TwoMoonSystemState;
} {
  const state = precomputedState ?? evaluateOrbitalSystem(config, timeHours);
  const A0 = config.moon1BaseAmplitudeM;
  const latRad = ((config.siteLatitudeDeg ?? 40.685) * Math.PI) / 180;
  const cosLat = Math.cos(latRad);
  const sinLat = Math.sin(latRad);
  const cos2Lat = cosLat * cosLat;
  const sin2Lat = Math.sin(2 * latRad);
  const zonalLatFactor = (3 * sinLat * sinLat - 1) / 3;

  // Gentle realistic coastal tidal wave phase gradient across ~25 km domain (~8 deg)
  const spatialPhaseRad = (xNorm - 0.5) * 0.14 + (yNorm - 0.5) * 0.05;

  const h1Angle = state.earthRotationRad + spatialPhaseRad - state.moon1.rightAscensionRad;
  const h2Angle = state.earthRotationRad + spatialPhaseRad - state.moon2.rightAscensionRad;

  const moon1M = bodyTideContribution(
    state.moon1.effectiveTidalWeight,
    state.moon1.effectiveZonalMean,
    h1Angle,
    state.moon1.declinationRad,
    A0,
    cos2Lat,
    sin2Lat,
    zonalLatFactor
  );
  const moon2M = bodyTideContribution(
    state.moon2.effectiveTidalWeight,
    state.moon2.effectiveZonalMean,
    h2Angle,
    state.moon2.declinationRad,
    A0,
    cos2Lat,
    sin2Lat,
    zonalLatFactor
  );
  const moon2RawM = bodyTideContribution(
    state.moon2.rawTidalWeight,
    state.moon2.rawZonalMean,
    h2Angle,
    state.moon2.declinationRad,
    A0,
    cos2Lat,
    sin2Lat,
    zonalLatFactor
  );

  let sunM = 0;
  if (state.sun) {
    const hSunAngle = state.earthRotationRad + spatialPhaseRad - state.sun.rightAscensionRad;
    sunM = bodyTideContribution(
      state.sun.effectiveTidalWeight,
      state.sun.effectiveZonalMean,
      hSunAngle,
      state.sun.declinationRad,
      A0,
      cos2Lat,
      sin2Lat,
      zonalLatFactor
    );
  }

  const tideM = moon1M + moon2M + sunM;
  const rawTideM = moon1M + moon2RawM + sunM;

  return { tideM, rawTideM, moon1M, moon2M, sunM, state };
}

/**
 * Determine an informative scan duration in hours covering at least one full
 * beat/synodic & orbital cycle (including both polar and equatorial passes)
 * so all 4 tide regimes appear cleanly.
 */
export function computeRecommendedWindowHours(config: OrbitalSystemConfig): number {
  const probe = evaluateOrbitalSystem(config, 0);
  const targetDays = Math.max(
    18,
    Math.min(48, Math.max(probe.beatPeriodDays * 2.1, probe.moon2.periodDays * 1.1))
  );
  return Math.round(targetDays) * 24;
}

interface Extremum {
  index: number;
  timeHours: number;
  value: number;
  kind: 'high' | 'low';
}

/**
 * Scan the tidal forcing over a full multi-day orbital window and locate
 * the four characteristic tide regimes:
 * - Peak High Tide (Constructive Alignment)
 * - Extreme Low Tide
 * - Cancellation / Low-Range Tide (Destructive / Quadrature)
 * - Asymmetric / Mixed Tide
 */
export function scanTideRegimes(
  config: OrbitalSystemConfig,
  windowHoursOverride?: number
): TideCycleScan {
  const windowHours = windowHoursOverride ?? computeRecommendedWindowHours(config);
  // 20-minute sample resolution gives crisp peaks and < 4ms scan time
  const sampleStepHours = 1 / 3;
  const count = Math.floor(windowHours / sampleStepHours) + 1;
  const samples: TideSample[] = new Array(count);

  let minTideM = Infinity;
  let maxTideM = -Infinity;
  let peakHighIdx = 0;
  let extremeLowIdx = 0;

  for (let i = 0; i < count; i++) {
    const t = i * sampleStepHours;
    const res = evaluateTideHeight(config, t, 0.5, 0.5);
    samples[i] = {
      timeHours: t,
      tideM: res.tideM,
      rawTideM: res.rawTideM,
      moon1M: res.moon1M,
      moon2M: res.moon2M,
      sunM: res.sunM,
      bulgeAlignment: res.state.bulgeAlignment,
      moon2Distance: res.state.moon2.distance,
    };

    if (res.tideM > maxTideM) {
      maxTideM = res.tideM;
      peakHighIdx = i;
    }
    if (res.tideM < minTideM) {
      minTideM = res.tideM;
      extremeLowIdx = i;
    }
  }

  // Rolling 24h range for each sample to detect Cancellation / Quadrature minimum range
  const halfDaySteps = Math.round(12 / sampleStepHours);
  const localRanges = new Float32Array(count);
  let minRangeVal = Infinity;
  let cancellationIdx = Math.floor(count * 0.5);
  let rangeSum = 0;
  let rangeCount = 0;

  for (let i = halfDaySteps; i < count - halfDaySteps; i++) {
    let wMin = Infinity;
    let wMax = -Infinity;
    for (let j = i - halfDaySteps; j <= i + halfDaySteps; j++) {
      const v = samples[j].tideM;
      if (v < wMin) wMin = v;
      if (v > wMax) wMax = v;
    }
    const r = wMax - wMin;
    localRanges[i] = r;
    rangeSum += r;
    rangeCount++;

    // Tie-break toward quadrature (negative bulge alignment)
    const quadratureBonus = samples[i].bulgeAlignment < 0 ? 0.985 : 1.0;
    if (r * quadratureBonus < minRangeVal) {
      minRangeVal = r * quadratureBonus;
      cancellationIdx = i;
    }
  }

  // Fill edges of localRanges
  for (let i = 0; i < halfDaySteps; i++) {
    localRanges[i] = localRanges[halfDaySteps] || (maxTideM - minTideM);
  }
  for (let i = count - halfDaySteps; i < count; i++) {
    localRanges[i] = localRanges[count - halfDaySteps - 1] || (maxTideM - minTideM);
  }

  // Detect local highs & lows for Asymmetric / Mixed Tide detection
  const highs: Extremum[] = [];
  const lows: Extremum[] = [];
  for (let i = 2; i < count - 2; i++) {
    const prev = samples[i - 1].tideM;
    const curr = samples[i].tideM;
    const next = samples[i + 1].tideM;
    if (curr >= prev && curr > next && curr >= samples[i - 2].tideM && curr >= samples[i + 2].tideM) {
      highs.push({ index: i, timeHours: samples[i].timeHours, value: curr, kind: 'high' });
    } else if (
      curr <= prev &&
      curr < next &&
      curr <= samples[i - 2].tideM &&
      curr <= samples[i + 2].tideM
    ) {
      lows.push({ index: i, timeHours: samples[i].timeHours, value: curr, kind: 'low' });
    }
  }

  let bestAsymmetryScore = -1;
  let asymmetricIdx = Math.floor(count * 0.35);
  let bestAsymmetryM = 0;

  // Score consecutive pairs of highs (~10-16 hours apart) for maximum diurnal/mixed inequality
  for (let i = 0; i < highs.length - 1; i++) {
    const hA = highs[i];
    const hB = highs[i + 1];
    const dt = hB.timeHours - hA.timeHours;
    if (dt < 6 || dt > 22) continue;

    const highDiff = Math.abs(hA.value - hB.value);
    // Find nearby consecutive lows too
    let lowDiff = 0;
    const midT = 0.5 * (hA.timeHours + hB.timeHours);
    for (let j = 0; j < lows.length - 1; j++) {
      if (Math.abs(lows[j].timeHours - midT) < 16) {
        lowDiff = Math.max(lowDiff, Math.abs(lows[j].value - lows[j + 1].value));
      }
    }

    const totalAsym = highDiff + 0.65 * lowDiff;
    // Avoid picking the exact same timestamp as Peak High if possible
    const distFromPeak = Math.abs(hA.timeHours - samples[peakHighIdx].timeHours);
    const distinctWeight = distFromPeak > 8 ? 1.0 : 0.72;

    if (totalAsym * distinctWeight > bestAsymmetryScore) {
      bestAsymmetryScore = totalAsym * distinctWeight;
      bestAsymmetryM = highDiff;
      // Jump to the higher of the asymmetric pair so the inequality is immediately striking
      asymmetricIdx = hA.value >= hB.value ? hA.index : hB.index;
    }
  }

  // Fallback for strongly diurnal or high-latitude polar regimes (1 peak per ~24-28h)
  if (bestAsymmetryScore < 0 && highs.length >= 2) {
    for (let i = 0; i < highs.length - 1; i++) {
      const hA = highs[i];
      const hB = highs[i + 1];
      const dt = hB.timeHours - hA.timeHours;
      if (dt < 18 || dt > 30) continue;
      const diff = Math.abs(hA.value - hB.value);
      if (diff > bestAsymmetryScore) {
        bestAsymmetryScore = diff;
        bestAsymmetryM = diff;
        asymmetricIdx = hA.value >= hB.value ? hA.index : hB.index;
      }
    }
  }

  // Ensure cancellation marker lands on a nearby local high inside the minimal-range window
  let cancelSnapIdx = cancellationIdx;
  let cancelSnapVal = -Infinity;
  for (
    let j = Math.max(0, cancellationIdx - Math.round(6 / sampleStepHours));
    j <= Math.min(count - 1, cancellationIdx + Math.round(6 / sampleStepHours));
    j++
  ) {
    if (samples[j].tideM > cancelSnapVal) {
      cancelSnapVal = samples[j].tideM;
      cancelSnapIdx = j;
    }
  }

  const makeMarker = (
    id: TideRegimeId,
    label: string,
    shortLabel: string,
    description: string,
    idx: number,
    asymmetryM = 0
  ): TideRegimeMarker => {
    const s = samples[idx];
    return {
      id,
      label,
      shortLabel,
      description,
      timeHours: s.timeHours,
      tideM: s.tideM,
      localRangeM: localRanges[idx],
      asymmetryM,
      bulgeAlignment: s.bulgeAlignment,
    };
  };

  const markers: Record<TideRegimeId, TideRegimeMarker> = {
    'peak-high': makeMarker(
      'peak-high',
      'Peak High Tide',
      'Peak High',
      'Constructive bulge alignment (syzygy + closest approach) driving maximum coastal inundation.',
      peakHighIdx
    ),
    'extreme-low': makeMarker(
      'extreme-low',
      'Extreme Low Tide',
      'Extreme Low',
      'Deepest gravitational trough exposing tidal flats, reefs, and shallow channel beds.',
      extremeLowIdx
    ),
    cancellation: makeMarker(
      'cancellation',
      'Cancellation Tide',
      'Cancellation',
      'Destructive quadrature where opposing lunar bulges compress the 24-hour tidal range.',
      cancelSnapIdx
    ),
    asymmetric: makeMarker(
      'asymmetric',
      'Asymmetric / Mixed',
      'Mixed / Asym',
      'Pronounced unequal consecutive highs and lows from orbital inclination, eccentricity, or phase offset.',
      asymmetricIdx,
      bestAsymmetryM
    ),
  };

  const markerList: TideRegimeMarker[] = [
    markers['peak-high'],
    markers['extreme-low'],
    markers.cancellation,
    markers.asymmetric,
  ];

  return {
    windowHours,
    sampleStepHours,
    samples,
    minTideM,
    maxTideM,
    meanRangeM: rangeCount > 0 ? rangeSum / rangeCount : maxTideM - minTideM,
    markers,
    markerList,
  };
}
