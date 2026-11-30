import React, { useCallback, useMemo, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Waves,
} from 'lucide-react';
import type {
  TideCycleScan,
  TideRegimeId,
  TideRegimeMarker,
} from '../physics/tides.ts';

export interface TimelineBarProps {
  cycleScan: TideCycleScan;
  timeHours: number;
  currentTideM: number;
  currentMoon1M: number;
  currentMoon2M: number;
  isPlaying: boolean;
  speedHoursPerSec: number;
  activeRegime: TideRegimeId | null;
  onTogglePlay: () => void;
  onSpeedChange: (speed: number) => void;
  onScrubTime: (timeHours: number, isFinal?: boolean) => void;
  onSelectRegime: (marker: TideRegimeMarker) => void;
}

const SPEED_OPTIONS = [
  { label: '0.5h/s', value: 0.5 },
  { label: '1.5h/s', value: 1.5 },
  { label: '3h/s', value: 3.0 },
  { label: '6h/s', value: 6.0 },
];

const REGIME_COLORS: Record<TideRegimeId, string> = {
  'peak-high': '#e06c5c',
  'extreme-low': '#5ca8e6',
  cancellation: '#2bb6a8',
  asymmetric: '#d99b43',
};

function formatSimTime(hours: number): string {
  const safe = Math.max(0, hours);
  const day = Math.floor(safe / 24) + 1;
  const remH = safe % 24;
  const hh = Math.floor(remH);
  const mm = Math.floor((remH - hh) * 60);
  return `Day ${String(day).padStart(2, '0')} · ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export const TimelineBar: React.FC<TimelineBarProps> = ({
  cycleScan,
  timeHours,
  currentTideM,
  currentMoon1M,
  currentMoon2M,
  isPlaying,
  speedHoursPerSec,
  activeRegime,
  onTogglePlay,
  onSpeedChange,
  onScrubTime,
  onSelectRegime,
}) => {
  const chartRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);

  const svgW = 920;
  const svgH = 74;
  const padX = 10;
  const padY = 9;
  const plotW = svgW - padX * 2;
  const plotH = svgH - padY * 2;

  const { minY, maxY, zeroY, tidePath, fillAbovePath, m2Path } = useMemo(() => {
    const absMax = Math.max(2.2, Math.abs(cycleScan.minTideM), Math.abs(cycleScan.maxTideM)) * 1.12;
    const minVal = -absMax;
    const maxVal = absMax;
    const span = maxVal - minVal;

    const toX = (t: number) => padX + (t / Math.max(1, cycleScan.windowHours)) * plotW;
    const toY = (v: number) => padY + (1 - (v - minVal) / span) * plotH;
    const zY = toY(0);

    const samples = cycleScan.samples;
    // Downsample slightly if huge so SVG path stays ultra-lightweight (~460 pts)
    const stride = Math.max(1, Math.floor(samples.length / 460));
    const linePts: string[] = [];
    const m2Pts: string[] = [];

    for (let i = 0; i < samples.length; i += stride) {
      const s = samples[i];
      const x = toX(s.timeHours).toFixed(1);
      const y = toY(s.tideM).toFixed(1);
      const ym2 = toY(s.moon2M).toFixed(1);
      const cmd = i === 0 ? 'M' : 'L';
      linePts.push(`${cmd}${x},${y}`);
      m2Pts.push(`${cmd}${x},${ym2}`);
    }
    const last = samples[samples.length - 1];
    linePts.push(`L${toX(last.timeHours).toFixed(1)},${toY(last.tideM).toFixed(1)}`);

    const pathStr = linePts.join(' ');
    const areaStr = `${pathStr} L${toX(last.timeHours).toFixed(1)},${zY.toFixed(1)} L${padX},${zY.toFixed(1)} Z`;

    return {
      minY: minVal,
      maxY: maxVal,
      zeroY: zY,
      tidePath: pathStr,
      fillAbovePath: areaStr,
      m2Path: m2Pts.join(' '),
    };
  }, [cycleScan, plotH, plotW]);

  const timeToX = useCallback(
    (t: number) => padX + (Math.max(0, Math.min(cycleScan.windowHours, t)) / Math.max(1, cycleScan.windowHours)) * plotW,
    [cycleScan.windowHours, plotW]
  );

  const clientXToTime = useCallback(
    (clientX: number) => {
      const svg = chartRef.current;
      if (!svg) return timeHours;
      const rect = svg.getBoundingClientRect();
      const rel = (clientX - rect.left) / Math.max(1, rect.width);
      const norm = Math.max(0, Math.min(1, (rel * svgW - padX) / plotW));
      return norm * cycleScan.windowHours;
    },
    [cycleScan.windowHours, plotW, timeHours]
  );

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    onScrubTime(clientXToTime(e.clientX), false);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return;
    onScrubTime(clientXToTime(e.clientX), false);
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    onScrubTime(clientXToTime(e.clientX), true);
  };

  const playheadX = timeToX(timeHours);

  const regimeIcon = (id: TideRegimeId) => {
    switch (id) {
      case 'peak-high':
        return <TrendingUp size={13} />;
      case 'extreme-low':
        return <TrendingDown size={13} />;
      case 'cancellation':
        return <Waves size={13} />;
      case 'asymmetric':
        return <Sparkles size={13} />;
    }
  };

  const regimeMetric = (m: TideRegimeMarker) => {
    if (m.id === 'cancellation') return `Δ ${m.localRangeM.toFixed(1)} m`;
    if (m.id === 'asymmetric') return `±${m.asymmetryM.toFixed(1)} m diff`;
    return `${m.tideM >= 0 ? '+' : ''}${m.tideM.toFixed(2)} m`;
  };

  return (
    <section className="timeline-bar" aria-label="Tide cycle timeline and regime presets">
      {/* Top Row: Tide-Type Regime Jump Presets + Playback & Instant Readout */}
      <div className="timeline-top-row">
        <div className="playback-group">
          <button
            id="btn-step-back"
            type="button"
            className="icon-btn"
            onClick={() => onScrubTime(Math.max(0, timeHours - 1), true)}
            title="Step back 1 hour"
            aria-label="Step back 1 hour"
          >
            <ChevronLeft size={15} />
          </button>
          <button
            id="btn-play-pause"
            type="button"
            className={`play-btn ${isPlaying ? 'playing' : ''}`}
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause simulation' : 'Play simulation'}
          >
            {isPlaying ? <Pause size={15} /> : <Play size={15} />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>
          <button
            id="btn-step-forward"
            type="button"
            className="icon-btn"
            onClick={() => onScrubTime(Math.min(cycleScan.windowHours, timeHours + 1), true)}
            title="Step forward 1 hour"
            aria-label="Step forward 1 hour"
          >
            <ChevronRight size={15} />
          </button>

          <div className="speed-pills" role="group" aria-label="Playback speed">
            {SPEED_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={speedHoursPerSec === opt.value ? 'active' : ''}
                onClick={() => onSpeedChange(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="clock-readout">
            <span className="clock-time">{formatSimTime(timeHours)}</span>
            <span className="clock-tide">
              η₀ {currentTideM >= 0 ? '+' : ''}
              {currentTideM.toFixed(2)} m
              <small>
                {' '}
                (M₁ {currentMoon1M >= 0 ? '+' : ''}
                {currentMoon1M.toFixed(1)} · M₂ {currentMoon2M >= 0 ? '+' : ''}
                {currentMoon2M.toFixed(1)})
              </small>
            </span>
          </div>
        </div>

        <div className="regime-presets" role="group" aria-label="Jump to tide regime">
          {cycleScan.markerList.map((marker) => {
            const isActive = activeRegime === marker.id;
            return (
              <button
                key={marker.id}
                id={`btn-regime-${marker.id}`}
                type="button"
                className={`regime-btn ${isActive ? 'active' : ''}`}
                style={{ '--regime-accent': REGIME_COLORS[marker.id] } as React.CSSProperties}
                onClick={() => onSelectRegime(marker)}
                title={`${marker.label}: ${marker.description}`}
              >
                <span className="regime-dot" />
                {regimeIcon(marker.id)}
                <span className="regime-name">{marker.shortLabel}</span>
                <span className="regime-val">{regimeMetric(marker)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Row: Scrubbable Multi-Day Tidal Waveform SVG */}
      <div className="waveform-wrap">
        <div className="waveform-y-labels" aria-hidden="true">
          <span>+{maxY.toFixed(1)}m</span>
          <span>0m</span>
          <span>{minY.toFixed(1)}m</span>
        </div>
        <svg
          ref={chartRef}
          id="tide-waveform-scrubber"
          viewBox={`0 0 ${svgW} ${svgH}`}
          preserveAspectRatio="none"
          className="waveform-svg"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          role="slider"
          aria-label="Scrub simulation time across tidal cycle"
          aria-valuemin={0}
          aria-valuemax={cycleScan.windowHours}
          aria-valuenow={Math.round(timeHours)}
        >
          <defs>
            <linearGradient id="tideAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2bb6a8" stopOpacity="0.34" />
              <stop offset="50%" stopColor="#2bb6a8" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#5ca8e6" stopOpacity="0.28" />
            </linearGradient>
          </defs>

          {/* Mean Sea Level zero line */}
          <line
            x1={padX}
            y1={zeroY}
            x2={svgW - padX}
            y2={zeroY}
            stroke="rgba(143, 163, 181, 0.25)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* Subtle Moon 2 component waveform */}
          <path
            d={m2Path}
            fill="none"
            stroke="rgba(217, 155, 67, 0.32)"
            strokeWidth="1"
          />

          {/* Combined tide fill & stroke */}
          <path d={fillAbovePath} fill="url(#tideAreaGrad)" />
          <path d={tidePath} fill="none" stroke="#5ed4c6" strokeWidth="1.5" />

          {/* Regime marker pins */}
          {cycleScan.markerList.map((m) => {
            const mx = timeToX(m.timeHours);
            const color = REGIME_COLORS[m.id];
            return (
              <g
                key={m.id}
                className="waveform-marker"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onSelectRegime(m);
                }}
              >
                <line
                  x1={mx}
                  y1={padY - 2}
                  x2={mx}
                  y2={svgH - padY + 2}
                  stroke={color}
                  strokeWidth="1.4"
                  strokeOpacity="0.82"
                  strokeDasharray="2 2"
                />
                <circle cx={mx} cy={padY} r={3.6} fill={color} stroke="#0a1016" strokeWidth="1" />
              </g>
            );
          })}

          {/* Playhead */}
          <line
            x1={playheadX}
            y1={2}
            x2={playheadX}
            y2={svgH - 2}
            stroke="#f0f5f9"
            strokeWidth="1.8"
          />
          <polygon
            points={`${playheadX - 4.5},2 ${playheadX + 4.5},2 ${playheadX},8`}
            fill="#f0f5f9"
          />
        </svg>
      </div>
    </section>
  );
};
