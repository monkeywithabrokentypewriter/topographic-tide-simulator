import type { DemGrid } from '../data/dem.ts';
import { evaluateOrbitalSystem, type OrbitalSystemConfig } from '../physics/orbit.ts';
import { evaluateTideHeight } from '../physics/tides.ts';
import { BathtubSolver, type SimulationFieldSnapshot, type SolverTelemetry } from './bathtub.ts';

const GRAVITY = 9.81;
const H_DRY = 0.015;
const MAX_VEL = 7.5;
const MANNING_N = 0.036;
const HYDRO_MAX_GRID = 128;

export interface HydroStepResult {
  width: number;
  height: number;
  timeHours: number;
  waterSurface: Float32Array;
  depth: Float32Array;
  velocityU: Float32Array;
  velocityV: Float32Array;
  wetMask: Uint8Array;
  stats: SolverTelemetry;
}

function resampleFloatGrid(
  src: Float32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  out: Float32Array<ArrayBuffer>
): Float32Array<ArrayBuffer> {
  if (srcW === dstW && srcH === dstH) {
    out.set(src);
    return out;
  }
  const sxScale = (srcW - 1) / Math.max(1, dstW - 1);
  const syScale = (srcH - 1) / Math.max(1, dstH - 1);
  for (let j = 0; j < dstH; j++) {
    const gy = j * syScale;
    const y0 = Math.floor(gy);
    const y1 = y0 + 1 < srcH ? y0 + 1 : srcH - 1;
    const ty = gy - y0;
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = j * dstW;
    for (let i = 0; i < dstW; i++) {
      const gx = i * sxScale;
      const x0 = Math.floor(gx);
      const x1 = x0 + 1 < srcW ? x0 + 1 : srcW - 1;
      const tx = gx - x0;
      const a = src[row0 + x0] * (1 - tx) + src[row0 + x1] * tx;
      const b = src[row1 + x0] * (1 - tx) + src[row1 + x1] * tx;
      out[dstRow + i] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

/**
 * 2D Depth-Averaged Shallow-Water (Saint-Venant) Solver on an Arakawa-C staggered grid.
 * Runs internally at up to 84x84 for rapid CFL-stable integration and upsamples cleanly
 * to the DEM display grid so 60 FPS playback and fast regime warm-starts run smoothly in a Web Worker.
 */
export class ShallowWaterCore {
  private sourceDem: DemGrid | null = null;
  private simDem: DemGrid | null = null;
  private width = 0;
  private height = 0;
  private dx = 320;

  // Cell-centered arrays on internal solver grid (width * height)
  private z = new Float32Array(0);
  private h = new Float32Array(0);
  private hNext = new Float32Array(0);
  private eta = new Float32Array(0);
  private uCenter = new Float32Array(0);
  private vCenter = new Float32Array(0);

  // Staggered face velocity arrays
  private uFace = new Float32Array(0);
  private uFaceTmp = new Float32Array(0);
  private vFace = new Float32Array(0);
  private vFaceTmp = new Float32Array(0);

  // Open ocean boundary cell lookup (0 = interior, 1 = outer row/col, 2 = sponge ring)
  private openBoundaryRing = new Uint8Array(0);
  private lastOceanTideM = 0;
  private lastOceanRateMPerHour = 0;
  private currentTimeHours = 0;
  private currentDt = 6.0;

  private bathtubInit = new BathtubSolver();

  public setDem(dem: DemGrid): void {
    this.sourceDem = dem;

    const simW = Math.min(HYDRO_MAX_GRID, dem.width);
    const simH = Math.min(HYDRO_MAX_GRID, dem.height);
    const simElev = resampleFloatGrid(
      dem.elevation,
      dem.width,
      dem.height,
      simW,
      simH,
      new Float32Array(simW * simH)
    );

    // Physical domain spans ~30-45 km so coastal wave transit lag and funnel amplification are clear
    const physicalSpanM = dem.width * dem.cellSizeM * 1.95;
    this.dx = Math.max(220, physicalSpanM / simW);

    this.simDem = {
      ...dem,
      width: simW,
      height: simH,
      cellSizeM: this.dx,
      elevation: simElev,
    };

    this.width = simW;
    this.height = simH;

    const n = simW * simH;
    this.z = simElev;
    this.h = new Float32Array(n);
    this.hNext = new Float32Array(n);
    this.eta = new Float32Array(n);
    this.uCenter = new Float32Array(n);
    this.vCenter = new Float32Array(n);

    this.uFace = new Float32Array((simW + 1) * simH);
    this.uFaceTmp = new Float32Array((simW + 1) * simH);
    this.vFace = new Float32Array(simW * (simH + 1));
    this.vFaceTmp = new Float32Array(simW * (simH + 1));

    this.openBoundaryRing = new Uint8Array(n);
    const { openEdges } = dem;
    for (let j = 0; j < simH; j++) {
      for (let i = 0; i < simW; i++) {
        let ring = 0;
        if (
          (openEdges.south && j === 0) ||
          (openEdges.north && j === simH - 1) ||
          (openEdges.west && i === 0) ||
          (openEdges.east && i === simW - 1)
        ) {
          ring = 1;
        } else if (
          (openEdges.south && j === 1) ||
          (openEdges.north && j === simH - 2) ||
          (openEdges.west && i === 1) ||
          (openEdges.east && i === simW - 2)
        ) {
          ring = 2;
        }
        this.openBoundaryRing[j * simW + i] = ring;
      }
    }
  }

  /**
   * Initialize from connected-component equilibrium state at (targetTimeHours - spinUpHours)
   * and integrate forward to targetTimeHours so estuarine lag, slope, and inlet currents
   * are physically established immediately after a jump or scrub.
   */
  public warmStart(
    orbitalConfig: OrbitalSystemConfig,
    targetTimeHours: number,
    spinUpHours = 1.5
  ): HydroStepResult | null {
    if (!this.simDem) return null;
    const t0 = performance.now();

    const startHours = targetTimeHours - spinUpHours;
    const initSnap = this.bathtubInit.solve(this.simDem, orbitalConfig, startHours);

    this.h.set(initSnap.depth);
    this.eta.set(initSnap.waterSurface);
    this.uFace.fill(0);
    this.vFace.fill(0);
    this.currentTimeHours = startHours;

    const oceanTideStart = evaluateTideHeight(
      orbitalConfig,
      startHours,
      this.simDem.oceanRefNorm.x,
      this.simDem.oceanRefNorm.y
    ).tideM;
    this.lastOceanTideM = oceanTideStart;
    this.lastOceanRateMPerHour = 0;

    return this.advanceTo(orbitalConfig, targetTimeHours, t0);
  }

  /** Advance hydrodynamic state from currentTimeHours to targetTimeHours */
  public advanceTo(
    orbitalConfig: OrbitalSystemConfig,
    targetTimeHours: number,
    perfStart?: number
  ): HydroStepResult | null {
    if (!this.simDem) return null;
    const t0 = perfStart ?? performance.now();

    const deltaHours = targetTimeHours - this.currentTimeHours;
    if (deltaHours < -1e-4 || deltaHours > 3.5) {
      return this.warmStart(orbitalConfig, targetTimeHours, 1.5);
    }

    const totalSeconds = Math.max(0, deltaHours * 3600);
    if (totalSeconds > 0) {
      let maxH = 6.0;
      for (let idx = 0; idx < this.h.length; idx++) {
        if (this.h[idx] > maxH) maxH = this.h[idx];
      }
      const waveSpeed = Math.sqrt(GRAVITY * Math.min(45, maxH + 2.0));
      const dtMax = Math.min(12.0, Math.max(2.2, (0.44 * this.dx) / (Math.SQRT2 * waveSpeed)));
      const numSteps = Math.max(1, Math.ceil(totalSeconds / dtMax));
      const clampedSteps = Math.min(numSteps, 900);
      const dt = totalSeconds / clampedSteps;
      this.currentDt = dt;

      const refreshStride = Math.max(1, Math.floor(180 / dt));
      let h00 = 0, h10 = 0, h01 = 0, h11 = 0;

      const updateTideCorners = (tHours: number) => {
        const st = evaluateOrbitalSystem(orbitalConfig, tHours);
        h00 = evaluateTideHeight(orbitalConfig, tHours, 0, 0, st).tideM;
        h10 = evaluateTideHeight(orbitalConfig, tHours, 1, 0, st).tideM;
        h01 = evaluateTideHeight(orbitalConfig, tHours, 0, 1, st).tideM;
        h11 = evaluateTideHeight(orbitalConfig, tHours, 1, 1, st).tideM;
      };

      for (let s = 0; s < clampedSteps; s++) {
        const simTimeHours = this.currentTimeHours + ((s + 1) * dt) / 3600;
        if (s % refreshStride === 0 || s === clampedSteps - 1) {
          updateTideCorners(simTimeHours);
        }
        this.stepOnce(dt, h00, h10, h01, h11);
      }

      const prevOcean = this.lastOceanTideM;
      const newOcean = evaluateTideHeight(
        orbitalConfig,
        targetTimeHours,
        this.simDem.oceanRefNorm.x,
        this.simDem.oceanRefNorm.y
      ).tideM;
      if (deltaHours > 1e-4) {
        const instRate = (newOcean - prevOcean) / deltaHours;
        this.lastOceanRateMPerHour = this.lastOceanRateMPerHour * 0.6 + instRate * 0.4;
      }
      this.lastOceanTideM = newOcean;
      this.currentTimeHours = targetTimeHours;
    }

    return this.buildSnapshot(orbitalConfig, performance.now() - t0);
  }

  private stepOnce(
    dt: number,
    h00: number,
    h10: number,
    h01: number,
    h11: number
  ): void {
    const w = this.width;
    const hgt = this.height;
    const invDx = 1 / this.dx;
    const z = this.z;
    const h = this.h;
    const hNext = this.hNext;
    const eta = this.eta;
    const u = this.uFace;
    const v = this.vFace;
    const uTmp = this.uFaceTmp;
    const vTmp = this.vFaceTmp;
    const uStride = w + 1;
    const gDtInvDx = dt * GRAVITY * invDx;
    const gN2 = GRAVITY * MANNING_N * MANNING_N;
    const gN2Shallow = GRAVITY * (MANNING_N * 1.55) * (MANNING_N * 1.55);

    // 1. Cell-center water surface elevation eta = z + h
    const n = w * hgt;
    for (let idx = 0; idx < n; idx++) {
      eta[idx] = z[idx] + h[idx];
    }

    // 2. X-face momentum update with fast implicit bottom friction
    for (let j = 0; j < hgt; j++) {
      const row = j * w;
      const uRow = j * uStride;
      uTmp[uRow] = 0;
      uTmp[uRow + w] = 0;

      for (let i = 1; i < w; i++) {
        const idxL = row + i - 1;
        const idxR = row + i;
        const hL = h[idxL];
        const hR = h[idxR];
        const uIdx = uRow + i;

        if (hL < H_DRY && hR < H_DRY) {
          uTmp[uIdx] = 0;
          continue;
        }

        const etaL = eta[idxL];
        const etaR = eta[idxR];
        const zL = z[idxL];
        const zR = z[idxR];

        if ((hL < H_DRY && etaR <= zL + H_DRY) || (hR < H_DRY && etaL <= zR + H_DRY)) {
          uTmp[uIdx] = 0;
          continue;
        }

        const maxEta = etaL > etaR ? etaL : etaR;
        const maxZ = zL > zR ? zL : zR;
        const hFace = maxEta - maxZ;
        if (hFace < H_DRY) {
          uTmp[uIdx] = 0;
          continue;
        }

        const uPrev = u[uIdx];
        const uStar = uPrev - gDtInvDx * (etaR - etaL);
        const hEff = hFace > 0.12 ? hFace : 0.12;
        // Fast h^(4/3) approximation via h * sqrt(sqrt(h)) = h^1.25 avoids slow Math.pow
        const dragCoeff = hFace < 0.7 ? gN2Shallow : gN2;
        const drag = (dragCoeff * Math.abs(uPrev)) / (hEff * Math.sqrt(Math.sqrt(hEff)));
        let uNew = uStar / (1 + dt * drag);

        if (uNew > MAX_VEL) uNew = MAX_VEL;
        else if (uNew < -MAX_VEL) uNew = -MAX_VEL;
        uTmp[uIdx] = uNew;
      }
    }

    // 3. Y-face momentum update
    for (let i = 0; i < w; i++) {
      vTmp[i] = 0;
      vTmp[hgt * w + i] = 0;
    }

    for (let j = 1; j < hgt; j++) {
      const rowS = (j - 1) * w;
      const rowN = j * w;
      for (let i = 0; i < w; i++) {
        const idxS = rowS + i;
        const idxN = rowN + i;
        const hS = h[idxS];
        const hN = h[idxN];

        if (hS < H_DRY && hN < H_DRY) {
          vTmp[idxN] = 0;
          continue;
        }

        const etaS = eta[idxS];
        const etaN = eta[idxN];
        const zS = z[idxS];
        const zN = z[idxN];

        if ((hS < H_DRY && etaN <= zS + H_DRY) || (hN < H_DRY && etaS <= zN + H_DRY)) {
          vTmp[idxN] = 0;
          continue;
        }

        const maxEta = etaS > etaN ? etaS : etaN;
        const maxZ = zS > zN ? zS : zN;
        const hFace = maxEta - maxZ;
        if (hFace < H_DRY) {
          vTmp[idxN] = 0;
          continue;
        }

        const vPrev = v[idxN];
        const vStar = vPrev - gDtInvDx * (etaN - etaS);
        const hEff = hFace > 0.12 ? hFace : 0.12;
        const dragCoeff = hFace < 0.7 ? gN2Shallow : gN2;
        const drag = (dragCoeff * Math.abs(vPrev)) / (hEff * Math.sqrt(Math.sqrt(hEff)));
        let vNew = vStar / (1 + dt * drag);

        if (vNew > MAX_VEL) vNew = MAX_VEL;
        else if (vNew < -MAX_VEL) vNew = -MAX_VEL;
        vTmp[idxN] = vNew;
      }
    }

    // 4. Mild horizontal eddy viscosity
    const visc = 0.015;
    for (let j = 1; j < hgt - 1; j++) {
      const uRow = j * uStride;
      for (let i = 1; i < w; i++) {
        const idx = uRow + i;
        const c = uTmp[idx];
        if (c === 0) {
          u[idx] = 0;
          continue;
        }
        u[idx] =
          c +
          visc * (uTmp[idx - 1] + uTmp[idx + 1] + uTmp[idx - uStride] + uTmp[idx + uStride] - 4 * c);
      }
    }
    for (let i = 0; i <= w; i++) {
      u[i] = uTmp[i];
      u[(hgt - 1) * uStride + i] = uTmp[(hgt - 1) * uStride + i];
    }

    for (let j = 1; j < hgt; j++) {
      const row = j * w;
      v[row] = vTmp[row];
      v[row + w - 1] = vTmp[row + w - 1];
      for (let i = 1; i < w - 1; i++) {
        const idx = row + i;
        const c = vTmp[idx];
        if (c === 0) {
          v[idx] = 0;
          continue;
        }
        v[idx] =
          c + visc * (vTmp[idx - 1] + vTmp[idx + 1] + vTmp[idx - w] + vTmp[idx + w] - 4 * c);
      }
    }
    for (let i = 0; i < w; i++) {
      v[i] = vTmp[i];
      v[hgt * w + i] = vTmp[hgt * w + i];
    }

    // 5. Upwind mass-conserving continuity update
    const dtOverDx = dt * invDx;
    for (let j = 0; j < hgt; j++) {
      const row = j * w;
      const uRow = j * uStride;
      for (let i = 0; i < w; i++) {
        const idx = row + i;
        const hC = h[idx];

        const uW = u[uRow + i];
        const qW = i > 0 ? uW * (uW >= 0 ? h[idx - 1] : hC) : 0;

        const uE = u[uRow + i + 1];
        const qE = i < w - 1 ? uE * (uE >= 0 ? hC : h[idx + 1]) : 0;

        const vS = v[idx];
        const qS = j > 0 ? vS * (vS >= 0 ? h[idx - w] : hC) : 0;

        const vN = v[idx + w];
        const qN = j < hgt - 1 ? vN * (vN >= 0 ? hC : h[idx + w]) : 0;

        const hUpdated = hC - dtOverDx * (qE - qW + qN - qS);
        hNext[idx] = hUpdated > 0 ? hUpdated : 0;
      }
    }

    // 6. Open-ocean tidal boundary forcing + radiation sponge
    const invW = 1 / Math.max(1, w - 1);
    const invH = 1 / Math.max(1, hgt - 1);
    const ringArr = this.openBoundaryRing;

    for (let j = 0; j < hgt; j++) {
      const ty = j * invH;
      const left = h00 + (h01 - h00) * ty;
      const right = h10 + (h11 - h10) * ty;
      const row = j * w;
      for (let i = 0; i < w; i++) {
        const idx = row + i;
        const ring = ringArr[idx];
        if (ring === 0) continue;

        const targetEta = left + (right - left) * (i * invW);
        const targetH = targetEta > z[idx] ? targetEta - z[idx] : 0;

        if (targetH > 0 || hNext[idx] > 0) {
          const relax = ring === 1 ? 0.55 : 0.16;
          hNext[idx] = hNext[idx] + relax * (targetH - hNext[idx]);
        }
      }
    }

    this.h = hNext;
    this.hNext = h;
  }

  private buildSnapshot(
    orbitalConfig: OrbitalSystemConfig,
    computeMs: number
  ): HydroStepResult {
    const srcDem = this.sourceDem!;
    const w = this.width;
    const hgt = this.height;
    const uStride = w + 1;

    const z = this.z;
    const h = this.h;
    const eta = this.eta;
    const uFace = this.uFace;
    const vFace = this.vFace;
    const uC = this.uCenter;
    const vC = this.vCenter;

    let maxSpeedMs = 0;

    for (let j = 0; j < hgt; j++) {
      const row = j * w;
      const uRow = j * uStride;
      for (let i = 0; i < w; i++) {
        const idx = row + i;
        const depthVal = h[idx];
        eta[idx] = z[idx] + depthVal;

        if (depthVal > H_DRY) {
          const uc = 0.5 * (uFace[uRow + i] + uFace[uRow + i + 1]);
          const vc = 0.5 * (vFace[idx] + vFace[idx + w]);
          uC[idx] = uc;
          vC[idx] = vc;
          const spd = Math.hypot(uc, vc);
          if (spd > maxSpeedMs) maxSpeedMs = spd;
        } else {
          uC[idx] = 0;
          vC[idx] = 0;
        }
      }
    }

    // Upsample hydrodynamic fields cleanly onto full DEM display resolution
    // Use wet-only masked interpolation for eta so dry cliffs never bleed mountain height into shoreline water
    const outW = srcDem.width;
    const outH = srcDem.height;
    const outN = outW * outH;
    const outEta = new Float32Array(outN);
    const outDepthRaw = resampleFloatGrid(h, w, hgt, outW, outH, new Float32Array(outN));
    const outU = resampleFloatGrid(uC, w, hgt, outW, outH, new Float32Array(outN));
    const outV = resampleFloatGrid(vC, w, hgt, outW, outH, new Float32Array(outN));
    const outMask = new Uint8Array(outN);

    const sxScale = (w - 1) / Math.max(1, outW - 1);
    const syScale = (hgt - 1) / Math.max(1, outH - 1);
    for (let j = 0; j < outH; j++) {
      const gy = j * syScale;
      const y0 = Math.floor(gy);
      const y1 = y0 + 1 < hgt ? y0 + 1 : hgt - 1;
      const ty = gy - y0;
      const row0 = y0 * w;
      const row1 = y1 * w;
      const dstRow = j * outW;
      for (let i = 0; i < outW; i++) {
        const gx = i * sxScale;
        const x0 = Math.floor(gx);
        const x1 = x0 + 1 < w ? x0 + 1 : w - 1;
        const tx = gx - x0;

        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;

        const i00 = row0 + x0;
        const i10 = row0 + x1;
        const i01 = row1 + x0;
        const i11 = row1 + x1;

        let etaSum = 0;
        let wSum = 0;
        if (h[i00] > H_DRY) { etaSum += eta[i00] * w00; wSum += w00; }
        if (h[i10] > H_DRY) { etaSum += eta[i10] * w10; wSum += w10; }
        if (h[i01] > H_DRY) { etaSum += eta[i01] * w01; wSum += w01; }
        if (h[i11] > H_DRY) { etaSum += eta[i11] * w11; wSum += w11; }

        outEta[dstRow + i] = wSum > 1e-4 ? etaSum / wSum : srcDem.elevation[dstRow + i];
      }
    }

    let wetCount = 0;
    let totalLandCells = 0;
    let floodedLandCells = 0;
    let maxDepthM = 0;
    const srcElev = srcDem.elevation;

    for (let idx = 0; idx < outN; idx++) {
      const isLand = srcElev[idx] > 0.25;
      if (isLand) totalLandCells++;
      // Ensure water surface matches exact high-res terrain contour at shoreline
      const d = outDepthRaw[idx] > H_DRY ? Math.max(0, outEta[idx] - srcElev[idx]) : 0;
      outDepthRaw[idx] = d;
      if (d > H_DRY) {
        outMask[idx] = 1;
        wetCount++;
        if (isLand && d > 0.02) floodedLandCells++;
        if (d > maxDepthM) maxDepthM = d;
      } else {
        outMask[idx] = 0;
        outEta[idx] = srcElev[idx];
        outU[idx] = 0;
        outV[idx] = 0;
      }
    }

    const oceanIdx =
      Math.round(srcDem.oceanRefNorm.y * (hgt - 1)) * w +
      Math.round(srcDem.oceanRefNorm.x * (w - 1));
    const innerIdx =
      Math.round(srcDem.innerProbeNorm.y * (hgt - 1)) * w +
      Math.round(srcDem.innerProbeNorm.x * (w - 1));

    const oceanLevelM =
      h[oceanIdx] > H_DRY
        ? eta[oceanIdx]
        : evaluateTideHeight(
            orbitalConfig,
            this.currentTimeHours,
            srcDem.oceanRefNorm.x,
            srcDem.oceanRefNorm.y
          ).tideM;

    const innerProbeLevelM = h[innerIdx] > H_DRY ? eta[innerIdx] : oceanLevelM;
    const headDifferenceM = innerProbeLevelM - oceanLevelM;

    let lagMinutes = 0;
    const absRate = Math.abs(this.lastOceanRateMPerHour);
    if (absRate > 0.1 && h[innerIdx] > H_DRY) {
      const rawLagHours = -headDifferenceM / this.lastOceanRateMPerHour;
      lagMinutes = Math.max(-180, Math.min(180, rawLagHours * 60));
    }

    return {
      width: outW,
      height: outH,
      timeHours: this.currentTimeHours,
      waterSurface: outEta,
      depth: outDepthRaw,
      velocityU: outU,
      velocityV: outV,
      wetMask: outMask,
      stats: {
        mode: 'hydrodynamic',
        gridWidth: w,
        gridHeight: hgt,
        cellSizeM: Math.round(this.dx),
        dtSeconds: this.currentDt,
        oceanLevelM,
        innerProbeLevelM,
        headDifferenceM,
        lagMinutes,
        floodedPct: (wetCount / outN) * 100,
        landFloodedPct: totalLandCells > 0 ? (floodedLandCells / totalLandCells) * 100 : 0,
        floodedLandKm2: floodedLandCells * (srcDem.cellSizeM / 1000) * (srcDem.cellSizeM / 1000),
        maxDepthM,
        maxSpeedMs,
        isolatedBasinCells: 0,
        computeMs,
        status: 'running',
      },
    };
  }
}

/** Worker message protocol */
export type HydroWorkerRequest =
  | {
      type: 'initDem';
      dem: DemGrid;
    }
  | {
      type: 'warmStart';
      requestId: number;
      orbitalConfig: OrbitalSystemConfig;
      targetTimeHours: number;
      spinUpHours?: number;
    }
  | {
      type: 'step';
      requestId: number;
      orbitalConfig: OrbitalSystemConfig;
      targetTimeHours: number;
    };

export type HydroWorkerResponse =
  | {
      type: 'ready';
    }
  | {
      type: 'frame';
      requestId: number;
      timeHours: number;
      width: number;
      height: number;
      waterSurface: Float32Array;
      depth: Float32Array;
      velocityU: Float32Array;
      velocityV: Float32Array;
      wetMask: Uint8Array;
      stats: SolverTelemetry;
    };

/**
 * Main-thread controller managing the Hydrodynamic Web Worker with automatic
 * in-flight coalescing so rapid slider/scrub events never queue up or freeze UI.
 */
export class HydrodynamicWorkerClient {
  private worker: Worker | null = null;
  private fallbackCore: ShallowWaterCore | null = null;
  private lastDem: DemGrid | null = null;
  private onFrame: (snapshot: SimulationFieldSnapshot, timeHours: number) => void;
  private onBusyChange?: (busy: boolean) => void;
  private inFlight = false;
  private pendingRequest: HydroWorkerRequest | null = null;
  private nextRequestId = 1;
  private disposed = false;

  constructor(
    onFrame: (snapshot: SimulationFieldSnapshot, timeHours: number) => void,
    onBusyChange?: (busy: boolean) => void
  ) {
    this.onFrame = onFrame;
    this.onBusyChange = onBusyChange;

    try {
      const worker = new Worker(new URL('./hydrodynamic.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (evt: MessageEvent<HydroWorkerResponse>) => {
        if (this.disposed) return;
        const msg = evt.data;
        if (msg.type === 'frame') {
          this.inFlight = false;
          this.onFrame(
            {
              width: msg.width,
              height: msg.height,
              waterSurface: msg.waterSurface,
              depth: msg.depth,
              velocityU: msg.velocityU,
              velocityV: msg.velocityV,
              wetMask: msg.wetMask,
              stats: msg.stats,
            },
            msg.timeHours
          );
          this.flushPending();
        }
      };
      worker.onerror = () => {
        this.switchToFallbackCore();
      };
      this.worker = worker;
    } catch {
      this.switchToFallbackCore();
    }
  }

  private switchToFallbackCore(): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore termination failure
      }
      this.worker = null;
    }
    if (!this.fallbackCore) {
      this.fallbackCore = new ShallowWaterCore();
      if (this.lastDem) {
        this.fallbackCore.setDem(this.lastDem);
      }
    }
    this.inFlight = false;
    this.flushPending();
  }

  public setDem(dem: DemGrid): void {
    this.lastDem = dem;
    this.pendingRequest = null;
    this.inFlight = false;

    if (this.worker) {
      const copy: DemGrid = {
        ...dem,
        elevation: new Float32Array(dem.elevation),
      };
      this.worker.postMessage({ type: 'initDem', dem: copy } satisfies HydroWorkerRequest, [
        copy.elevation.buffer,
      ]);
    } else if (this.fallbackCore) {
      this.fallbackCore.setDem(dem);
    }
  }

  public requestWarmStart(
    orbitalConfig: OrbitalSystemConfig,
    targetTimeHours: number,
    spinUpHours = 1.5
  ): void {
    const req: HydroWorkerRequest = {
      type: 'warmStart',
      requestId: this.nextRequestId++,
      orbitalConfig,
      targetTimeHours,
      spinUpHours,
    };
    this.enqueue(req);
  }

  public requestStep(orbitalConfig: OrbitalSystemConfig, targetTimeHours: number): void {
    const req: HydroWorkerRequest = {
      type: 'step',
      requestId: this.nextRequestId++,
      orbitalConfig,
      targetTimeHours,
    };
    this.enqueue(req);
  }

  private dispatch(req: HydroWorkerRequest): void {
    if (this.worker) {
      this.worker.postMessage(req);
      return;
    }
    if (!this.fallbackCore) {
      this.switchToFallbackCore();
    }
    window.setTimeout(() => {
      if (this.disposed || !this.fallbackCore) return;
      const res =
        req.type === 'warmStart'
          ? this.fallbackCore.warmStart(req.orbitalConfig, req.targetTimeHours, req.spinUpHours ?? 1.5)
          : req.type === 'step'
            ? this.fallbackCore.advanceTo(req.orbitalConfig, req.targetTimeHours)
            : null;
      this.inFlight = false;
      if (res) {
        this.onFrame(
          {
            width: res.width,
            height: res.height,
            waterSurface: res.waterSurface,
            depth: res.depth,
            velocityU: res.velocityU,
            velocityV: res.velocityV,
            wetMask: res.wetMask,
            stats: res.stats,
          },
          res.timeHours
        );
      }
      this.flushPending();
    }, 0);
  }

  private enqueue(req: HydroWorkerRequest): void {
    if (this.disposed) return;
    if (!this.inFlight) {
      this.inFlight = true;
      this.onBusyChange?.(true);
      this.dispatch(req);
    } else {
      if (this.pendingRequest?.type === 'warmStart' && req.type === 'step') {
        this.pendingRequest = {
          ...this.pendingRequest,
          orbitalConfig: req.orbitalConfig,
          targetTimeHours: req.targetTimeHours,
        };
      } else {
        this.pendingRequest = req;
      }
    }
  }

  private flushPending(): void {
    if (this.pendingRequest && !this.disposed) {
      const next = this.pendingRequest;
      this.pendingRequest = null;
      this.inFlight = true;
      this.dispatch(next);
    } else {
      this.onBusyChange?.(false);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.worker?.terminate();
    this.worker = null;
  }
}
