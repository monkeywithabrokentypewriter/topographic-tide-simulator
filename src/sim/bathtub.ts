import type { DemGrid } from '../data/dem.ts';
import type { OrbitalSystemConfig } from '../physics/orbit.ts';
import { evaluateOrbitalSystem } from '../physics/orbit.ts';
import { evaluateTideHeight } from '../physics/tides.ts';

/**
 * Cell wetness state:
 * 0 = dry land above tide level
 * 1 = inundated (connected to open ocean)
 * 2 = isolated inland depression below tide level (blocked by terrain ridge)
 */
export type CellWetState = 0 | 1 | 2;

export interface SimulationFieldSnapshot {
  width: number;
  height: number;
  /** Water surface elevation eta (meters relative to MSL) */
  waterSurface: Float32Array;
  /** Local water depth max(0, eta - z) in meters */
  depth: Float32Array;
  /** Eastward depth-averaged velocity u (m/s), null in bathtub mode */
  velocityU: Float32Array | null;
  /** Northward depth-averaged velocity v (m/s), null in bathtub mode */
  velocityV: Float32Array | null;
  /** Wet/dry/isolated mask: 0 = dry, 1 = wet, 2 = isolated depression */
  wetMask: Uint8Array;
  /** Summary metrics for UI telemetry */
  stats: SolverTelemetry;
}

export interface SolverTelemetry {
  mode: 'bathtub' | 'hydrodynamic';
  gridWidth: number;
  gridHeight: number;
  cellSizeM: number;
  /** Effective time step in seconds (0 for instantaneous equilibrium bathtub) */
  dtSeconds: number;
  /** Open-ocean reference water elevation (m) */
  oceanLevelM: number;
  /** Inner estuary/lagoon probe water elevation (m) */
  innerProbeLevelM: number;
  /** Hydrodynamic head difference (inner - ocean) in meters (0 in bathtub) */
  headDifferenceM: number;
  /** Estimated phase lag in minutes (0 in bathtub) */
  lagMinutes: number;
  /** Fraction of grid cells currently wet [0, 100] */
  floodedPct: number;
  /** Fraction of above-MSL land cells (z > 0.25m) currently inundated [0, 100] */
  landFloodedPct: number;
  /** Area of above-MSL land currently inundated (square kilometers) */
  floodedLandKm2: number;
  /** Max water depth across flooded cells (m) */
  maxDepthM: number;
  /** Max flow speed |u| across domain (m/s), 0 in bathtub */
  maxSpeedMs: number;
  /** Number of inland cells below sea level protected by ridges */
  isolatedBasinCells: number;
  /** Computation time of last update (ms) */
  computeMs: number;
  /** Worker status message */
  status: 'ready' | 'warming' | 'running';
}

export class BathtubSolver {
  private width = 0;
  private height = 0;
  private waterSurface = new Float32Array(0);
  private depth = new Float32Array(0);
  private wetMask = new Uint8Array(0);
  private targetLevel = new Float32Array(0);
  private queue = new Int32Array(0);

  private ensureCapacity(width: number, height: number): void {
    const n = width * height;
    if (this.width === width && this.height === height && this.waterSurface.length === n) {
      return;
    }
    this.width = width;
    this.height = height;
    this.waterSurface = new Float32Array(n);
    this.depth = new Float32Array(n);
    this.wetMask = new Uint8Array(n);
    this.targetLevel = new Float32Array(n);
    this.queue = new Int32Array(n);
  }

  /**
   * Solve equilibrium inundation using elevation threshold + 4-connected BFS
   * flood fill seeded from open-ocean boundary cells.
   */
  public solve(
    dem: DemGrid,
    orbitalConfig: OrbitalSystemConfig,
    timeHours: number
  ): SimulationFieldSnapshot {
    const t0 = performance.now();
    const { width, height, elevation, openEdges } = dem;
    this.ensureCapacity(width, height);

    const n = width * height;
    const state = evaluateOrbitalSystem(orbitalConfig, timeHours);

    // Precompute spatially-varying tidal potential surface along x/y
    const invW = 1 / Math.max(1, width - 1);
    const invH = 1 / Math.max(1, height - 1);
    // Evaluate at 4 corners and bilinearly interpolate for ultra-fast <0.1ms field evaluation
    const h00 = evaluateTideHeight(orbitalConfig, timeHours, 0, 0, state).tideM;
    const h10 = evaluateTideHeight(orbitalConfig, timeHours, 1, 0, state).tideM;
    const h01 = evaluateTideHeight(orbitalConfig, timeHours, 0, 1, state).tideM;
    const h11 = evaluateTideHeight(orbitalConfig, timeHours, 1, 1, state).tideM;

    const targetLevel = this.targetLevel;
    const wetMask = this.wetMask;
    const depth = this.depth;
    const waterSurface = this.waterSurface;
    const queue = this.queue;

    for (let j = 0; j < height; j++) {
      const ty = j * invH;
      const left = h00 + (h01 - h00) * ty;
      const right = h10 + (h11 - h10) * ty;
      const rowOffset = j * width;
      for (let i = 0; i < width; i++) {
        const idx = rowOffset + i;
        targetLevel[idx] = left + (right - left) * (i * invW);
        wetMask[idx] = 0;
        depth[idx] = 0;
        waterSurface[idx] = elevation[idx];
      }
    }

    // Seed BFS from open-ocean boundary cells where terrain lies below target tide height
    let head = 0;
    let tail = 0;

    const trySeed = (idx: number) => {
      if (wetMask[idx] === 0 && elevation[idx] < targetLevel[idx]) {
        wetMask[idx] = 1;
        queue[tail++] = idx;
      }
    };

    if (openEdges.south) {
      for (let i = 0; i < width; i++) trySeed(i);
    }
    if (openEdges.north) {
      const topRow = (height - 1) * width;
      for (let i = 0; i < width; i++) trySeed(topRow + i);
    }
    if (openEdges.west) {
      for (let j = 0; j < height; j++) trySeed(j * width);
    }
    if (openEdges.east) {
      for (let j = 0; j < height; j++) trySeed(j * width + (width - 1));
    }

    // 4-connected BFS prevents water leaking diagonally across thin coastal levees
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0) {
        const nb = idx - 1;
        if (wetMask[nb] === 0 && elevation[nb] < targetLevel[nb]) {
          wetMask[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (x < width - 1) {
        const nb = idx + 1;
        if (wetMask[nb] === 0 && elevation[nb] < targetLevel[nb]) {
          wetMask[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (y > 0) {
        const nb = idx - width;
        if (wetMask[nb] === 0 && elevation[nb] < targetLevel[nb]) {
          wetMask[nb] = 1;
          queue[tail++] = nb;
        }
      }
      if (y < height - 1) {
        const nb = idx + width;
        if (wetMask[nb] === 0 && elevation[nb] < targetLevel[nb]) {
          wetMask[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }

    // Populate water surface, depth, isolated depressions, and summary stats
    let wetCount = 0;
    let totalLandCells = 0;
    let floodedLandCells = 0;
    let isolatedBasinCells = 0;
    let maxDepthM = 0;

    for (let idx = 0; idx < n; idx++) {
      const isLand = elevation[idx] > 0.25;
      if (isLand) totalLandCells++;

      if (wetMask[idx] === 1) {
        const eta = targetLevel[idx];
        const d = Math.max(0, eta - elevation[idx]);
        waterSurface[idx] = eta;
        depth[idx] = d;
        wetCount++;
        if (isLand && d > 0.02) floodedLandCells++;
        if (d > maxDepthM) maxDepthM = d;
      } else if (elevation[idx] < targetLevel[idx] - 0.02) {
        // Below tide elevation, yet hydraulically disconnected from the open sea
        wetMask[idx] = 2;
        isolatedBasinCells++;
      }
    }

    const oceanIdx =
      Math.round(dem.oceanRefNorm.y * (height - 1)) * width +
      Math.round(dem.oceanRefNorm.x * (width - 1));
    const innerIdx =
      Math.round(dem.innerProbeNorm.y * (height - 1)) * width +
      Math.round(dem.innerProbeNorm.x * (width - 1));

    const oceanLevelM = targetLevel[oceanIdx];
    const innerProbeLevelM =
      wetMask[innerIdx] === 1 ? waterSurface[innerIdx] : targetLevel[innerIdx];

    return {
      width,
      height,
      waterSurface,
      depth,
      velocityU: null,
      velocityV: null,
      wetMask,
      stats: {
        mode: 'bathtub',
        gridWidth: width,
        gridHeight: height,
        cellSizeM: dem.cellSizeM,
        dtSeconds: 0,
        oceanLevelM,
        innerProbeLevelM,
        headDifferenceM: innerProbeLevelM - oceanLevelM,
        lagMinutes: 0,
        floodedPct: (wetCount / n) * 100,
        landFloodedPct: totalLandCells > 0 ? (floodedLandCells / totalLandCells) * 100 : 0,
        floodedLandKm2: floodedLandCells * (dem.cellSizeM / 1000) * (dem.cellSizeM / 1000),
        maxDepthM,
        maxSpeedMs: 0,
        isolatedBasinCells,
        computeMs: performance.now() - t0,
        status: 'ready',
      },
    };
  }
}
