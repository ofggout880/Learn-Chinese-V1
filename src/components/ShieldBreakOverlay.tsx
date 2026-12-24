import { useEffect, useState, type CSSProperties } from 'react';
import type { ShieldEvent } from '../services/progressionEngine';
import './ShieldBreakOverlay.css';

interface ShieldBreakOverlayProps {
  event: ShieldEvent;
  triggerKey: number;
  onDone: () => void;
}

const SPARKS: Array<{ sx: string; sy: string }> = [
  { sx: '-92px', sy: '-58px' },
  { sx: '88px', sy: '-64px' },
  { sx: '-104px', sy: '26px' },
  { sx: '98px', sy: '34px' },
  { sx: '-48px', sy: '-96px' },
  { sx: '52px', sy: '88px' },
  { sx: '-36px', sy: '92px' },
  { sx: '12px', sy: '-102px' },
];

const SHARDS: Array<{ points: string; tx: string; ty: string; rot: string; stroke: string; strokeWidth: string }> = [
  { points: '60,8 16,24 22,52 60,62', tx: '-68px', ty: '-56px', rot: '-38deg', stroke: '#a7f3d0', strokeWidth: '1.6' },
  { points: '60,8 104,24 98,52 60,62', tx: '72px', ty: '-52px', rot: '42deg', stroke: '#a7f3d0', strokeWidth: '1.6' },
  { points: '22,52 60,62 28,84', tx: '-96px', ty: '-8px', rot: '-54deg', stroke: '#6ee7b7', strokeWidth: '1.4' },
  { points: '98,52 60,62 92,84', tx: '94px', ty: '-12px', rot: '48deg', stroke: '#6ee7b7', strokeWidth: '1.4' },
  { points: '28,84 60,62 60,104 42,108', tx: '-62px', ty: '64px', rot: '-32deg', stroke: '#6ee7b7', strokeWidth: '1.4' },
  { points: '92,84 60,62 60,104 78,108', tx: '66px', ty: '58px', rot: '36deg', stroke: '#6ee7b7', strokeWidth: '1.4' },
  { points: '42,108 60,104 60,124', tx: '-26px', ty: '96px', rot: '-26deg', stroke: '#6ee7b7', strokeWidth: '1.4' },
  { points: '78,108 60,104 60,124', tx: '28px', ty: '94px', rot: '28deg', stroke: '#6ee7b7', strokeWidth: '1.4' },
];

export function ShieldBreakOverlay({ event, triggerKey, onDone }: ShieldBreakOverlayProps) {
  const durationMs = event === 'broken' ? 1400 : 1100;
  const [amberShards, setAmberShards] = useState(false);

  useEffect(() => {
    setAmberShards(false);
    let amberTimer: number | undefined;
    if (event === 'broken') {
      amberTimer = window.setTimeout(() => setAmberShards(true), Math.round(durationMs * 0.29));
    }
    const doneTimer = window.setTimeout(() => onDone(), durationMs + 40);
    return () => {
      if (amberTimer !== undefined) window.clearTimeout(amberTimer);
      window.clearTimeout(doneTimer);
    };
  }, [event, triggerKey, durationMs, onDone]);

  const gradIdJade = `shieldJadeGrad_${triggerKey}`;
  const gradIdAmber = `shieldAmberGrad_${triggerKey}`;

  return (
    <div
      key={triggerKey}
      className={`shield-overlay playing playing-${event}`}
      style={{ '--shield-dur': `${durationMs}ms` } as CSSProperties}
      role="status"
      aria-live="polite"
      data-testid={`shield-overlay-${event}`}
    >
      <div className="shield-stage">
        <div className="shield-shockwave" />
        <div className="shield-impact-flash" />

        {SPARKS.map((sp, i) => (
          <div
            key={i}
            className="shield-spark"
            style={{ '--sx': sp.sx, '--sy': sp.sy } as CSSProperties}
          />
        ))}

        <svg className="shield-svg" viewBox="0 0 120 132" fill="none" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id={gradIdJade} x1="18" y1="10" x2="104" y2="124" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#34d399" />
              <stop offset="52%" stopColor="#10b981" />
              <stop offset="100%" stopColor="#047857" />
            </linearGradient>
            <linearGradient id={gradIdAmber} x1="18" y1="10" x2="104" y2="124" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#fcd34d" />
              <stop offset="55%" stopColor="#f59e0b" />
              <stop offset="100%" stopColor="#b45309" />
            </linearGradient>
          </defs>

          {SHARDS.map((sh, i) => (
            <polygon
              key={i}
              className="shield-shard"
              style={{ '--tx': sh.tx, '--ty': sh.ty, '--rot': sh.rot } as CSSProperties}
              points={sh.points}
              fill={`url(#${amberShards ? gradIdAmber : gradIdJade})`}
              stroke={sh.stroke}
              strokeWidth={sh.strokeWidth}
              strokeLinejoin="round"
            />
          ))}

          <path
            className="shield-crack-line"
            d="M60 12 L56 34 L63 48 L60 62 L52 78 L60 104 L60 121 M24 52 L44 58 L60 62 L79 56 L96 52 M31 82 L60 62 L89 82"
            stroke="#fef08a"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      <div className="shield-caption">
        {event === 'broken'
          ? 'Bouclier brisé · Passage en Orange'
          : 'Bouclier fissuré · Mot toujours Vert'}
      </div>
    </div>
  );
}
