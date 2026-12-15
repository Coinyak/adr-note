import React, { useEffect, useRef, useState } from 'react';
import { getCanvas2dContext } from '../utils/aiEffects';
import { delay } from '../utils/timing';
import { useAnimationFrame } from '../workspace/useAnimationFrame';
import './PrismIntro.css';

export interface IntroGateInput {
  reducedMotion: boolean;
}

export const PRISM_INTRO_STORY_DURATION = 2.76;
export const PRISM_INTRO_TIME_SCALE = 1.42;

/**
 * 동작 줄이기가 꺼져 있으면 앱을 켤 때마다 오프닝을 재생한다(클릭 또는 Esc로 건너뛸 수 있다).
 */
export function shouldPlayPrismIntro({
  reducedMotion,
}: IntroGateInput): boolean {
  return !reducedMotion;
}

interface PrismIntroProps {
  onComplete: () => void;
  readyToPlay?: boolean;
}

const CTRL = [
  [-170, 434, 145, 342, 276, 735, 673, 454],
  [673, 454, 848, 330, 997, 111, 1168, 218],
  [1168, 218, 1365, 341, 1163, 633, 955, 537],
  [955, 537, 803, 466, 650, 162, 438, 222],
  [438, 222, 250, 275, 321, 490, 486, 391],
  [486, 391, 508, 378, 517, 373, 543, 370],
] as const;

const PALETTE = [
  '352798', '7758eb', 'ac8efe', 'ea90f5', 'ff809e', 'ffa15b', 'ffdb7a',
  '91ebc2', '49cfdc', '5470ef', '6b37dd', 'a272fd', 'dfbaff', 'ff86b7',
  'ffcb8e', 'a3f2d5', '58cfee', '6e64ef', '4d2cbc',
].map((hex) => [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)));

const GLOWS: ReadonlyArray<readonly [number, number, number]> = [
  [0.201, 1.08, 17],
  [0.291, -1.3, 10],
  [0.374, -0.82, 21],
  [0.476, 0.98, 11],
  [0.566, -1.05, 17],
  [0.692, 0.78, 12],
  [0.774, -1.22, 21],
  [0.872, 0.88, 9],
  [0.932, -0.96, 11],
];

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const lin = (x: number, a: number, b: number) => clamp((x - a) / (b - a));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number, a: number, b: number) => {
  const u = lin(x, a, b);
  return u * u * (3 - 2 * u);
};
const ease = (x: number, a: number, b: number) => {
  const u = lin(x, a, b);
  return u < 0.5 ? 8 * u ** 4 : 1 - 8 * (1 - u) ** 4;
};

function tint(z: number, v = 0): string {
  const scaled = clamp(z) * (PALETTE.length - 1);
  const idx = scaled | 0;
  const frac = scaled - idx;
  const a = PALETTE[idx];
  const b = PALETTE[Math.min(idx + 1, PALETTE.length - 1)];
  const ch = (k: number) => {
    const q = mix(a[k], b[k], frac);
    return Math.round(v < 0 ? q * (1 + v) : mix(q, 255, Math.min(1, v)));
  };
  return `rgb(${ch(0)},${ch(1)},${ch(2)})`;
}

/**
 * 앱 시작 시 종이 위 무지개 프리즘 잉크 궤적이 로고와 문서 화면으로 이어지는 오프닝.
 */
export const PrismIntro: React.FC<PrismIntroProps> = ({ onComplete, readyToPlay = true }) => {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wordRef = useRef<HTMLDivElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const renderFrameRef = useRef<((t: number) => void) | null>(null);
  const closeRef = useRef<(() => void) | null>(null);
  const animTimeRef = useRef(0);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(true);

  useEffect(() => {
    const layer = layerRef.current;
    const backdrop = backdropRef.current;
    const canvas = canvasRef.current;
    const spot = wordRef.current;
    const ctx = getCanvas2dContext(canvas);

    const reduced =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    if (!layer || !canvas || !spot || !ctx || reduced?.matches) {
      onCompleteRef.current();
      return;
    }

    if (!readyToPlay) {
      setReady(false);
      return;
    }

    let active = true;
    const abortController = new AbortController();
    animTimeRef.current = 0;

    const homeShell = document.querySelector<HTMLElement>('.home-shell');
    const prevHomeInert = homeShell?.inert ?? false;
    if (homeShell) homeShell.inert = true;
    homeShell?.classList.add('prism-intro-active');
    const dock = document.querySelector<HTMLElement>('.home-header .brand');
    const stack = document.querySelector<HTMLElement>('.home-grid');
    let leaf = document.querySelector<HTMLElement>('.folio');
    if (dock) dock.style.opacity = '0';
    if (stack) stack.style.opacity = '0';
    spot.style.opacity = '0';
    const mascotImg = spot.firstElementChild as HTMLElement | null;

    const { PI, sin, cos, sqrt, abs, min, max, pow } = Math;
    const TAU = 2 * PI;

    const TINT_Z_BUCKETS = 128;
    const TINT_V_BUCKETS = 33;
    const tintCache = new Array<string>(TINT_Z_BUCKETS * TINT_V_BUCKETS);
    const tintCached = (z: number, v = 0): string => {
      const zi = Math.min(TINT_Z_BUCKETS - 1, Math.max(0, (clamp(z) * (TINT_Z_BUCKETS - 1) + 0.5) | 0));
      const vi = Math.min(
        TINT_V_BUCKETS - 1,
        Math.max(0, (clamp((v + 0.25) / 1.25) * (TINT_V_BUCKETS - 1) + 0.5) | 0),
      );
      const key = zi * TINT_V_BUCKETS + vi;
      let hit = tintCache[key];
      if (!hit) {
        hit = tint(zi / (TINT_Z_BUCKETS - 1), (vi / (TINT_V_BUCKETS - 1)) * 1.25 - 0.25);
        tintCache[key] = hit;
      }
      return hit;
    };

    const TEX_W = 256;
    const TEX_H = 96;
    const ribbonCanvas = document.createElement('canvas');
    ribbonCanvas.width = TEX_W;
    ribbonCanvas.height = TEX_H;
    const ribbonTexCtx = getCanvas2dContext(ribbonCanvas);
    const ribbonTex = ribbonTexCtx ? ribbonCanvas : null;
    if (ribbonTexCtx) {
      const stops = [
        [0, -0.1], [0.03, 0.4], [0.07, 0.02], [0.19, 0.28], [0.4, 0.66],
        [0.51, 0.79], [0.63, 0.29], [0.86, -0.04], [0.974, 0.22], [1, 0.66],
      ] as const;
      for (let col = 0; col < TEX_W; col += 1) {
        const s = col / (TEX_W - 1);
        const g = ribbonTexCtx.createLinearGradient(0, 0, 0, TEX_H);
        for (const [pos, light] of stops) {
          g.addColorStop(pos, tint(s + (pos - 0.5) * 0.112, light));
        }
        ribbonTexCtx.fillStyle = g;
        ribbonTexCtx.fillRect(col, 0, 1, TEX_H);
      }
    }

    const SHINE_SIZE = 96;
    const SHINE_R = 18;
    const SHINE_BUCKETS = 12;
    const buildShineSprite = (color: string): HTMLCanvasElement | null => {
      const sprite = document.createElement('canvas');
      sprite.width = SHINE_SIZE;
      sprite.height = SHINE_SIZE;
      const sctx = getCanvas2dContext(sprite);
      if (!sctx) return null;
      const half = SHINE_SIZE / 2;
      sctx.translate(half, half);
      const g = sctx.createRadialGradient(0, 0, 0, 0, 0, SHINE_R * 2.5);
      g.addColorStop(0, 'white');
      g.addColorStop(0.13, color);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      sctx.fillStyle = g;
      sctx.globalAlpha = 0.48;
      sctx.fillRect(-half, -half, SHINE_SIZE, SHINE_SIZE);
      const star = (rad: number, fill: string) => {
        sctx.beginPath();
        sctx.moveTo(0, -rad * 1.36);
        sctx.bezierCurveTo(0.11 * rad, -0.21 * rad, 0.12 * rad, -0.08 * rad, rad, 0);
        sctx.bezierCurveTo(0.12 * rad, 0.08 * rad, 0.11 * rad, 0.21 * rad, 0, rad * 1.36);
        sctx.bezierCurveTo(-0.11 * rad, 0.21 * rad, -0.12 * rad, 0.08 * rad, -rad, 0);
        sctx.bezierCurveTo(-0.12 * rad, -0.08 * rad, -0.11 * rad, -0.21 * rad, 0, -rad * 1.36);
        sctx.fillStyle = fill;
        sctx.fill();
      };
      sctx.globalAlpha = 1;
      star(SHINE_R, color);
      star(SHINE_R * 0.69, 'white');
      return sprite;
    };
    const shineSprites = Array.from({ length: SHINE_BUCKETS }, (_, i) =>
      buildShineSprite(tint(i / (SHINE_BUCKETS - 1), 0.1)),
    );
    const purpleShineSprite = buildShineSprite('#9475fa');
    const amberShineSprite = buildShineSprite('#f19e60');
    const shineSpriteFor = (z: number) =>
      shineSprites[Math.min(SHINE_BUCKETS - 1, Math.max(0, Math.floor(clamp(z) * (SHINE_BUCKETS - 1) + 0.5)))] ?? null;

    let seed = 7678;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

    const raw: Array<{ x: number; y: number; l: number }> = [];
    let travel = 0;
    let lastPt: { x: number; y: number; l: number } | undefined;
    for (const p of CTRL) {
      for (let i = 0; i <= 200; i += 1) {
        if (!i && raw.length) continue;
        const u = i / 200;
        const v = 1 - u;
        const d = (j: number) => v ** 3 * p[j] + 3 * v * v * u * p[j + 2] + 3 * v * u * u * p[j + 4] + u ** 3 * p[j + 6];
        const x = d(0);
        const y = d(1);
        if (lastPt) travel += Math.hypot(x - lastPt.x, y - lastPt.y);
        lastPt = { x, y, l: travel };
        raw.push(lastPt);
      }
    }

    const N = 280;
    let rawIdx = 1;
    const path = Array.from({ length: N + 1 }, (_, i) => {
      const s = i / N;
      const len = travel * s;
      while (rawIdx < raw.length - 1 && raw[rawIdx].l < len) rawIdx += 1;
      const a = raw[rawIdx - 1];
      const b = raw[rawIdx];
      const segLen = b.l - a.l || 1;
      const u = (len - a.l) / segLen;
      const face = cos(PI * (s * 3.7 - 0.31) + 0.32 * sin(12 * s + 0.6));
      return {
        s,
        x: mix(a.x, b.x, u),
        y: mix(a.y, b.y, u),
        nx: -(b.y - a.y) / segLen,
        ny: (b.x - a.x) / segLen,
        w: (1.7 + (41 + 16 * sin(17 * s + 0.4)) * face) * (1 - 0.41 * smooth(s, 0.78, 0.96)),
        face,
      };
    });

    const sparks = Array.from({ length: 110 }, (_, i) => {
      const s = 0.07 + 0.92 * rnd();
      return {
        s,
        born: 1.29 * (1 - (1 - clamp((s - 0.038) / 0.962)) ** (1 / 1.17)),
        v: (rnd() - 0.5) * 2,
        dx: rnd() - 0.5,
        dy: rnd() - 0.5,
        speed: 30 + rnd() * 130,
        r: 1.3 + pow(rnd(), 3) * 4.5,
        life: 0.36 + rnd() * 0.61,
        glint: i % 11 === 0,
        chip: i % 3 === 0,
        a: rnd() * TAU,
      };
    });

    let width = window.innerWidth;
    let height = window.innerHeight;
    let scaleRatio = 1;
    let px = 1;
    let wordW = 320;
    let wordH = 72;
    let station = dock?.getBoundingClientRect();
    let stationRefreshed = false;
    let canvasClearedAfterInk = false;
    let lastReveal = -1;

    let lastDockOpacity = '';
    let lastStackOpacity = '';
    let lastStackTransform = '';
    let lastSpotOpacity = '';

    const measureWord = () => {
      wordW = spot.offsetWidth || 320;
      wordH = spot.offsetHeight || 72;
    };

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      scaleRatio = Math.min(width / 1440, height / 810);
      px = Math.min(window.devicePixelRatio || 1, 1.5, 1920 / Math.max(1, width));
      canvas.width = Math.round(width * px);
      canvas.height = Math.round(height * px);
      station = dock?.getBoundingClientRect();
      spot.style.fontSize = `${72 * scaleRatio}px`;
      measureWord();
    };

    const shine = (
      x: number,
      y: number,
      r: number,
      sprite: HTMLCanvasElement | null,
      opacity: number,
      rotation: number,
    ) => {
      if (!ctx || !sprite || opacity < 0.01 || r < 0.05) return;
      const size = r * (SHINE_SIZE / SHINE_R);
      ctx.save();
      ctx.translate(x, y);
      if (rotation) ctx.rotate(rotation);
      ctx.globalAlpha = opacity;
      ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
      ctx.restore();
    };

    const render = (t: number) => {
      if (!ctx) return;
      if (!stationRefreshed && t >= 1.75) {
        if (!station || station.width === 0) {
          station = dock?.getBoundingClientRect();
        }
        stationRefreshed = true;
      }
      if (t <= 1.90) {
        canvasClearedAfterInk = false;
        const head = clamp(0.038 + 0.962 * (1 - (1 - lin(t, 0, 1.29)) ** 1.17));
        const tail = smooth(t, 1.008, 1.584);
        const baseS = px * scaleRatio;
        const baseOx = px * (width / 2 - 720 * scaleRatio);
        const baseOy = px * (height / 2 - 405 * scaleRatio);
        ctx.setTransform(px, 0, 0, px, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.setTransform(baseS, 0, 0, baseS, baseOx, baseOy);

        const i0 = max(0, Math.floor(tail * N));
        const i1 = min(N, Math.ceil(head * N));
        const points: Array<{ x: number; y: number; nx: number; ny: number; w: number; s: number; thick: number; face: number }> = [];

        if (i1 > i0) {
          for (let i = i0; i <= i1; i += 1) {
            const p = path[i];
            const thick = (0.04 + 0.96 * smooth(p.s, tail, tail + 0.18)) * (0.035 + 0.965 * smooth(p.s, head, head - 0.114));
            const w = p.w * thick;
            const wind = sin(12 * p.s - 4 * t) * 11 * sin(PI * p.s);
            points.push({ x: p.x + p.nx * wind, y: p.y + p.ny * wind, nx: p.nx, ny: p.ny, w, s: p.s, thick, face: p.face });
          }
          const anchor = (p: (typeof points)[number], z: number): [number, number] => {
            const r = p.w * z;
            return [p.x + p.nx * r, p.y + p.ny * r];
          };
          const back = smooth(t, 0.02, 0.15) * (1 - smooth(t, 1.315, 1.582));

          const band = (z: number, alpha: number, thick: number, light: number, offset: number, phase: number, texture = 0) => {
            const effectiveAlpha = alpha * back;
            if (effectiveAlpha < 0.015) return;
            const calc = (p: (typeof points)[number]): [number, number] => {
              const q = z + sin(p.s * 13 - 3 * t + phase) * offset;
              const r = p.w * q + (texture ? sin(19 * p.s + phase - 2.3 * t) * texture * p.thick : 0);
              return [p.x + p.nx * r, p.y + p.ny * r];
            };
            const step = light === 1 && thick > 0 ? 12 : 8;
            ctx.globalAlpha = effectiveAlpha;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            for (let i = 0; i < points.length - 1; i += step) {
              const end = min(i + step, points.length - 1);
              const p = points[i];
              const [x, y] = calc(p);
              ctx.beginPath();
              ctx.moveTo(x, y);
              if (end === i + 1) {
                const [ex, ey] = calc(points[end]);
                ctx.lineTo(ex, ey);
              } else {
                let [cx, cy] = calc(points[i + 1]);
                for (let j = i + 1; j < end - 1; j += 1) {
                  const [nx, ny] = calc(points[j + 1]);
                  ctx.quadraticCurveTo(cx, cy, 0.5 * (cx + nx), 0.5 * (cy + ny));
                  cx = nx;
                  cy = ny;
                }
                const [ex, ey] = calc(points[end]);
                ctx.quadraticCurveTo(cx, cy, ex, ey);
              }
              ctx.lineWidth = max(0.18, (thick > 0 ? thick : -thick * (0.88 + abs(p.w))) * (0.06 + 0.94 * sqrt(p.thick)));
              ctx.strokeStyle = light === 1 ? '#fff' : tintCached(p.s + 0.052 * z + 0.038 * sin(11 * p.s - 3 * t), light);
              ctx.stroke();
            }
          };

          band(-1.42, 0.34, 1.15, 0.12, 0.16, 1, 24);
          band(1.62, 0.5, 1.12, 0.24, 0.1, 5, 31);
          band(1.2, 0.5, 2.3, 0.28, 0.06, 0.9, 12);

          ctx.globalAlpha = 0.987 * back;
          if (ribbonTex) {
            for (let i = 0; i < points.length - 1; i += 1) {
              const p = points[i];
              const q = points[i + 1];
              const tx = (q.x - p.x) * 1.2;
              const ty = (q.y - p.y) * 1.2;
              const avgW = 0.5 * (p.w + q.w);
              if (abs(avgW) < 0.08 || tx * tx + ty * ty < 0.01) continue;
              ctx.setTransform(
                baseS * tx,
                baseS * ty,
                baseS * p.nx * avgW,
                baseS * p.ny * avgW,
                baseOx + baseS * p.x,
                baseOy + baseS * p.y,
              );
              const u = clamp(p.s + 0.028 * sin(12 * p.s - 3.7 * t));
              const sx = Math.min(TEX_W - 2, Math.floor(u * (TEX_W - 2)));
              ctx.drawImage(ribbonTex, sx, 0, 2, TEX_H, 0, -1, 1, 2);
            }
            ctx.setTransform(baseS, 0, 0, baseS, baseOx, baseOy);
          } else {
            for (let i = 0; i < points.length - 1; i += 1) {
              const p = points[i];
              const q = points[i + 1];
              const a = anchor(p, -1);
              const b = anchor(p, 1);
              const c = anchor(q, 1);
              const d = anchor(q, -1);
              const dx = (q.x - p.x) * 0.62;
              const dy = (q.y - p.y) * 0.62;
              ctx.fillStyle = tintCached(p.s + 0.028 * sin(12 * p.s - 3.7 * t), 0.25);
              ctx.beginPath();
              ctx.moveTo(a[0], a[1]);
              ctx.lineTo(b[0], b[1]);
              ctx.lineTo(c[0] + dx, c[1] + dy);
              ctx.lineTo(d[0] + dx, d[1] + dy);
              ctx.closePath();
              ctx.fill();
            }
          }

          band(-0.97, 0.84, 1.65, -0.05, 0, 0);
          band(0.88, 0.86, 1.4, 1, 0.07, 1);
          band(0.98, 0.84, 1.4, -0.1, 0.03, 0);
          band(0.24, 0.82, -0.095, 1, 0.4, 2);
          band(-0.45, 0.7, 1.25, 1, 0.17, 3);
          band(0.42, 0.5, 1.6, 0.08, 0.17, 0.2);
          for (let i = 0; i < 3; i += 1) {
            band((i - 1) / 1.1, 0.48, 0.85, i % 2 ? 0.91 : -0.07, 0.08, i * 0.85, 5);
          }

          for (const [s, z, r] of GLOWS) {
            const idx = Math.round(s * N) - i0;
            const pt = points[idx];
            if (!pt) continue;
            const u = clamp(1 - abs((head - s) - 0.21) / 0.245);
            const [gx, gy] = anchor(pt, z);
            shine(gx, gy, r * (0.2 + 0.94 * u), shineSpriteFor(s), pt.thick * back, 0.14 * sin(t * 4 + s * 30));
          }
          const tip = points[points.length - 1];
          shine(tip.x, tip.y, 21 + sin(t * 16) * 3, shineSpriteFor(tip.s), back, 0.45 * t);
        }

        for (const sp of sparks) {
          const u = (t - sp.born) / sp.life;
          if (u <= 0 || u >= 1) continue;
          const p = path[Math.round(sp.s * N)];
          const rad = sp.v * (11 + abs(p.w) + sp.speed * u);
          const x = p.x + p.nx * rad + sp.dx * u * 120;
          const y = p.y + p.ny * rad + sp.dy * u * 145 + 24 * u * u;
          const alpha = sin(PI * u) ** 0.9 * (1 - smooth(t, 1.36, 1.81));
          const r = sp.r * alpha;
          if (sp.glint) {
            shine(x, y, r * 2.2 + 1, shineSpriteFor(p.s + 0.07 * sp.v), alpha * 0.97, 0.7 * u - 0.31);
            continue;
          }
          const c = tintCached(p.s + 0.07 * sp.v, 0.015);
          if (!sp.chip) {
            ctx.globalAlpha = alpha * 0.73;
            ctx.fillStyle = c;
            ctx.beginPath();
            ctx.arc(x, y, r * 0.42, 0, TAU);
            ctx.fill();
            continue;
          }
          const ang = sp.a + u * 3;
          const cosA = cos(ang);
          const sinA = sin(ang);
          const rx = 0.56 * r;
          const ry = 0.94 * r;
          ctx.globalAlpha = alpha * 0.83;
          ctx.fillStyle = c;
          ctx.beginPath();
          ctx.moveTo(x - rx * cosA, y - rx * sinA);
          ctx.lineTo(x + ry * sinA, y - ry * cosA);
          ctx.lineTo(x + rx * cosA, y + rx * sinA);
          ctx.lineTo(x - ry * sinA, y + ry * cosA);
          ctx.closePath();
          ctx.fill();
        }

        if (t > 1.24 && t < 1.88) {
          const f = sin(PI * lin(t, 1.24, 1.88));
          shine(720 - wordW / 2 / Math.max(0.2, scaleRatio) + 23, 405 - 29, 16 * f, purpleShineSprite, f, 0.22);
          shine(720 + wordW / 2 / Math.max(0.2, scaleRatio) + 9, 405 - 17, 8 * f, amberShineSprite, f, -0.2);
        }
      } else if (!canvasClearedAfterInk) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvasClearedAfterInk = true;
      }

      if (t >= 1.24) {
        const enter = 1 - (1 - lin(t, 1.255, 1.65)) ** 3;
        const move = ease(t, 1.87, 2.62);
        const targetLeft = station?.left ?? 40;
        const targetTop = station?.top ?? 16;
        const targetW = station?.width || 136;
        const targetH = station?.height || 32;
        const scale1 = targetW / wordW;
        const x = mix(width * 0.5, targetLeft + targetW / 2, move);
        const y = mix(height * 0.5 + 12 * scaleRatio * (1 - enter), targetTop + targetH / 2, move);
        const spotOpacity = String(smooth(t, 1.35, 1.585) * (1 - smooth(t, 2.51, 2.62)));
        if (spotOpacity !== lastSpotOpacity) {
          lastSpotOpacity = spotOpacity;
          spot.style.opacity = spotOpacity;
        }
        const scale = mix(0.92 + 0.08 * enter + 0.01 * sin(enter * PI), scale1, move);
        spot.style.transform = `translate3d(${x - wordW / 2}px,${y - wordH / 2}px,0) scale(${scale})`;
        if (mascotImg) {
          mascotImg.style.transform = `rotate(${-13 * (1 - enter)}deg)`;
        }
      }

      const reveal = smooth(t, 2.035, 2.58);
      if (reveal !== lastReveal) {
        lastReveal = reveal;
        if (backdrop) backdrop.style.opacity = String(1 - reveal);
      }
      if (t >= 2.035) {
        if (dock) {
          const nextDockOpacity = String(smooth(t, 2.53, 2.63));
          if (nextDockOpacity !== lastDockOpacity) {
            lastDockOpacity = nextDockOpacity;
            dock.style.opacity = nextDockOpacity;
          }
        }
        if (stack) {
          const nextStackOpacity = String(smooth(t, 2.04, 2.56));
          if (nextStackOpacity !== lastStackOpacity) {
            lastStackOpacity = nextStackOpacity;
            stack.style.opacity = nextStackOpacity;
          }
          const nextStackTransform = `translate3d(${-22 * (1 - reveal)}px,0,0)`;
          if (nextStackTransform !== lastStackTransform) {
            lastStackTransform = nextStackTransform;
            stack.style.transform = nextStackTransform;
          }
        }
        if (t >= 2.08 && !leaf) {
          leaf = document.querySelector<HTMLElement>('.folio');
        }
        if (leaf) {
          const open = 1 - (1 - lin(t, 2.08, 2.74)) ** 3;
          leaf.style.transform = `translate3d(0,${(1 - open) * 46}px,0) rotate(${(1 - open) * -6}deg)`;
          leaf.style.opacity = String(clamp(open * 1.45));
        }
      }
    };

    const cleanupAnimation = () => {
      abortController.abort();
      active = false;
      renderFrameRef.current = null;
      closeRef.current = null;
      homeShell?.classList.remove('prism-intro-active');
      for (const el of [dock, stack, leaf ?? document.querySelector<HTMLElement>('.folio')]) {
        if (!el) continue;
        el.style.removeProperty('opacity');
        el.style.removeProperty('transform');
      }
      if (homeShell) homeShell.inert = prevHomeInert;
      window.removeEventListener('keydown', keyListener, true);
      window.removeEventListener('resize', resize);
      reduced?.removeEventListener('change', close);
    };

    const close = () => {
      if (!active) return;
      cleanupAnimation();
      setRunning(false);
      onCompleteRef.current();
    };

    const keyListener = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    };

    renderFrameRef.current = render;
    closeRef.current = close;

    window.addEventListener('keydown', keyListener, true);
    window.addEventListener('resize', resize);
    reduced?.addEventListener('change', close);
    resize();
    void document.fonts?.ready?.then(() => {
      if (active) measureWord();
    });
    setReady(true);
    void delay(3600, abortController.signal).then(() => {
      if (active) close();
    });

    return cleanupAnimation;
  }, [readyToPlay]);

  useAnimationFrame(running && ready && readyToPlay, (dt) => {
    const dtSec = Math.min(Math.max(0, dt), 0.1);
    const nextT = animTimeRef.current + dtSec * PRISM_INTRO_TIME_SCALE;
    animTimeRef.current = nextT;
    if (nextT >= PRISM_INTRO_STORY_DURATION) {
      closeRef.current?.();
      return;
    }
    renderFrameRef.current?.(nextT);
  });

  return (
    <div
      id="arrival"
      ref={layerRef}
      className="prism-arrival"
      aria-hidden="true"
      onClick={(e) => {
        e.stopPropagation();
        if (closeRef.current) closeRef.current();
        else onCompleteRef.current();
      }}
    >
      <div ref={backdropRef} className="prism-backdrop" />
      <div id="word" ref={wordRef} className="prism-word">
        <img alt="" src="/mascot/icon.svg" />
        <span>ADR Note</span>
      </div>
      <canvas ref={canvasRef} />
    </div>
  );
};
