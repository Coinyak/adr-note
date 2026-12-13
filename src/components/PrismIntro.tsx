import React, { useEffect, useRef, useState } from 'react';
import { delay } from '../utils/timing';
import { useAnimationFrame } from '../workspace/useAnimationFrame';
import './PrismIntro.css';

export const INTRO_SEEN_STORAGE_KEY = 'adr_note_intro_seen_v1';

export interface IntroGateInput {
  introSeen: boolean;
  onboardingDone: boolean;
  hasSavedCases: boolean;
  reducedMotion: boolean;
}

/**
 * 첫 실행(기존 설정·저장 문서·재실행 이력 없음, 동작 줄이기 꺼짐)일 때만 1회 오프닝을 허용한다.
 */
export function shouldPlayPrismIntro({
  introSeen,
  onboardingDone,
  hasSavedCases,
  reducedMotion,
}: IntroGateInput): boolean {
  return !introSeen && !onboardingDone && !hasSavedCases && !reducedMotion;
}

export function readIntroSeenSafe(): boolean {
  try {
    return Boolean(window.localStorage.getItem(INTRO_SEEN_STORAGE_KEY));
  } catch {
    return true;
  }
}

export function markIntroSeenSafe(): void {
  try {
    window.localStorage.setItem(INTRO_SEEN_STORAGE_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

interface PrismIntroProps {
  onComplete: () => void;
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
 * 첫 실행 시 종이 위 무지개 프리즘 잉크 궤적이 로고와 문서 화면으로 이어지는 1회 오프닝.
 */
export const PrismIntro: React.FC<PrismIntroProps> = ({ onComplete }) => {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wordRef = useRef<HTMLDivElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const renderFrameRef = useRef<((t: number) => void) | null>(null);
  const closeRef = useRef<(() => void) | null>(null);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(true);

  useEffect(() => {
    const layer = layerRef.current;
    const canvas = canvasRef.current;
    const spot = wordRef.current;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas?.getContext('2d') ?? null;
    } catch {
      ctx = null;
    }

    const reduced =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    if (!layer || !canvas || !spot || !ctx || reduced?.matches) {
      if (reduced?.matches) markIntroSeenSafe();
      onCompleteRef.current();
      return;
    }

    markIntroSeenSafe();

    let active = true;
    const abortController = new AbortController();

    const homeShell = document.querySelector<HTMLElement>('.home-shell');
    const prevHomeInert = homeShell?.inert ?? false;
    if (homeShell) homeShell.inert = true;
    const dock = document.querySelector<HTMLElement>('.home-header .brand');
    const stack = document.querySelector<HTMLElement>('.home-grid');
    const leaf = document.querySelector<HTMLElement>('.folio');

    const { PI, sin, cos, sqrt, abs, min, max, pow } = Math;
    const TAU = 2 * PI;

    let seed = 7678;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

    const raw: Array<{ x: number; y: number; l: number }> = [];
    let travel = 0;
    let lastPt: { x: number; y: number; l: number } | undefined;
    for (const p of CTRL) {
      for (let i = 0; i <= 170; i += 1) {
        if (!i && raw.length) continue;
        const u = i / 170;
        const v = 1 - u;
        const d = (j: number) => v ** 3 * p[j] + 3 * v * v * u * p[j + 2] + 3 * v * u * u * p[j + 4] + u ** 3 * p[j + 6];
        const x = d(0);
        const y = d(1);
        if (lastPt) travel += Math.hypot(x - lastPt.x, y - lastPt.y);
        lastPt = { x, y, l: travel };
        raw.push(lastPt);
      }
    }

    const N = 610;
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

    const sparks = Array.from({ length: 480 }, (_, i) => ({
      s: 0.07 + 0.92 * rnd(),
      v: (rnd() - 0.5) * 2,
      dx: rnd() - 0.5,
      dy: rnd() - 0.5,
      speed: 30 + rnd() * 130,
      r: 1.2 + pow(rnd(), 3) * 4.4,
      life: 0.36 + rnd() * 0.61,
      glint: i % 11 === 0,
      chip: i % 3 === 0,
      a: rnd() * TAU,
    }));

    let width = window.innerWidth;
    let height = window.innerHeight;
    let scaleRatio = 1;
    let px = 1;
    let station = dock?.getBoundingClientRect();

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      scaleRatio = Math.min(width / 1440, height / 810);
      px = Math.min(window.devicePixelRatio || 1, 1.75, 2100 / Math.max(1, width));
      canvas.width = Math.round(width * px);
      canvas.height = Math.round(height * px);
      station = dock?.getBoundingClientRect();
      spot.style.fontSize = `${72 * scaleRatio}px`;
    };

    const shine = (x: number, y: number, r: number, color: string, opacity: number, rotation: number) => {
      if (!ctx || opacity < 0.01 || r < 0.05) return;
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = opacity;
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 2.5);
      g.addColorStop(0, 'white');
      g.addColorStop(0.13, color);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.globalAlpha *= 0.48;
      ctx.fillRect(-r * 2.5, -r * 2.5, 5 * r, 5 * r);
      ctx.rotate(rotation);
      const star = (rad: number, fill: string) => {
        ctx.beginPath();
        ctx.moveTo(0, -rad * 1.36);
        ctx.bezierCurveTo(0.11 * rad, -0.21 * rad, 0.12 * rad, -0.08 * rad, rad, 0);
        ctx.bezierCurveTo(0.12 * rad, 0.08 * rad, 0.11 * rad, 0.21 * rad, 0, rad * 1.36);
        ctx.bezierCurveTo(-0.11 * rad, 0.21 * rad, -0.12 * rad, 0.08 * rad, -rad, 0);
        ctx.bezierCurveTo(-0.12 * rad, -0.08 * rad, -0.11 * rad, -0.21 * rad, 0, -rad * 1.36);
        ctx.fillStyle = fill;
        ctx.fill();
      };
      ctx.globalAlpha = opacity;
      star(r, color);
      star(r * 0.69, 'white');
      ctx.restore();
    };

    const render = (t: number) => {
      if (!ctx) return;
      const head = clamp(0.038 + 0.962 * (1 - (1 - lin(t, 0, 1.29)) ** 1.17));
      const tail = smooth(t, 1.008, 1.584);
      ctx.setTransform(px, 0, 0, px, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.translate(width / 2 - 720 * scaleRatio, height / 2 - 405 * scaleRatio);
      ctx.scale(scaleRatio, scaleRatio);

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
          const calc = (p: (typeof points)[number]): [number, number] => {
            const q = z + sin(p.s * 13 - 3 * t + phase) * offset;
            const r = p.w * q + (texture ? sin(19 * p.s + phase - 2.3 * t) * texture * p.thick : 0);
            return [p.x + p.nx * r, p.y + p.ny * r];
          };
          ctx.globalAlpha = alpha * back;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          for (let i = 0; i < points.length - 1; i += 5) {
            const p = points[i];
            const [x, y] = calc(p);
            ctx.beginPath();
            ctx.moveTo(x, y);
            for (let j = i + 1; j <= min(i + 5, points.length - 1); j += 1) {
              const [nx, ny] = calc(points[j]);
              ctx.lineTo(nx, ny);
            }
            ctx.lineWidth = max(0.18, (thick > 0 ? thick : -thick * (0.88 + abs(p.w))) * (0.06 + 0.94 * sqrt(p.thick)));
            ctx.strokeStyle = light === 1 ? '#fff' : tint(p.s + 0.052 * z + 0.038 * sin(11 * p.s - 3 * t), light);
            ctx.stroke();
          }
        };

        band(-1.42, 0.34, 1.15, 0.12, 0.16, 1, 24);
        band(1.62, 0.5, 1.12, 0.24, 0.1, 5, 31);
        band(1.2, 0.5, 2.3, 0.28, 0.06, 0.9, 12);

        for (let i = 0; i < points.length - 1; i += 1) {
          const p = points[i];
          const q = points[i + 1];
          const a = anchor(p, -1);
          const b = anchor(p, 1);
          const c = anchor(q, 1);
          const d = anchor(q, -1);
          const g = ctx.createLinearGradient(a[0], a[1], b[0], b[1]);
          const u = p.s + 0.028 * sin(12 * p.s - 3.7 * t);
          for (const [pos, light] of [
            [0, -0.1], [0.03, 0.4], [0.07, 0.02], [0.19, 0.28], [0.4, 0.66],
            [0.51, 0.79], [0.63, 0.29], [0.86, -0.04], [0.974, 0.22], [1, 0.66],
          ] as const) {
            const z = u + (pos - 0.5) * 0.112 + 0.016 * sin(13 * p.s + pos * 3 - t * 2);
            g.addColorStop(pos, tint(z, light + 0.052 * sin(48 * p.s - 2.9 * t + pos * 7)));
          }
          ctx.globalAlpha = 0.987 * back;
          const dx = (q.x - p.x) * 0.62;
          const dy = (q.y - p.y) * 0.62;
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.lineTo(c[0] + dx, c[1] + dy);
          ctx.lineTo(d[0] + dx, d[1] + dy);
          ctx.closePath();
          ctx.fill();
        }

        band(-0.97, 0.84, 1.65, -0.05, 0, 0);
        band(0.88, 0.86, 1.4, 1, 0.07, 1);
        band(0.98, 0.84, 1.4, -0.1, 0.03, 0);
        band(0.24, 0.82, -0.095, 1, 0.4, 2);
        band(-0.45, 0.7, 1.25, 1, 0.17, 3);
        band(0.42, 0.5, 1.6, 0.08, 0.17, 0.2);
        for (let i = 0; i < 9; i += 1) band((i - 4) / 3.7, 0.4, 0.85, i % 2 ? 0.91 : -0.07, 0.08, i * 0.71, 5);

        for (const [s, z, r] of GLOWS) {
          const idx = Math.round(s * N) - i0;
          const pt = points[idx];
          if (!pt) continue;
          const u = clamp(1 - abs((head - s) - 0.21) / 0.245);
          const [gx, gy] = anchor(pt, z);
          shine(gx, gy, r * (0.2 + 0.94 * u), tint(s, 0.1), pt.thick * back, 0.14 * sin(t * 4 + s * 30));
        }
        const tip = points[points.length - 1];
        shine(tip.x, tip.y, 21 + sin(t * 16) * 3, tint(tip.s), back, 0.45 * t);
      }

      for (const sp of sparks) {
        const born = 1.29 * (1 - (1 - clamp((sp.s - 0.038) / 0.962)) ** (1 / 1.17));
        const u = (t - born) / sp.life;
        if (u <= 0 || u >= 1) continue;
        const p = path[Math.round(sp.s * N)];
        const rad = sp.v * (11 + abs(p.w) + sp.speed * u);
        const x = p.x + p.nx * rad + sp.dx * u * 120;
        const y = p.y + p.ny * rad + sp.dy * u * 145 + 24 * u * u;
        const alpha = sin(PI * u) ** 0.9 * (1 - smooth(t, 1.36, 1.81));
        const r = sp.r * alpha;
        const c = tint(p.s + 0.07 * sp.v, 0.015);
        if (sp.glint) {
          shine(x, y, r * 2.2 + 1, c, alpha * 0.97, 0.7 * u - 0.31);
          continue;
        }
        ctx.save();
        ctx.translate(x, y);
        ctx.globalAlpha = alpha * (sp.chip ? 0.83 : 0.73);
        ctx.rotate(sp.a + u * 3);
        ctx.fillStyle = c;
        if (sp.chip) {
          ctx.beginPath();
          ctx.moveTo(-0.58 * r, 0);
          ctx.lineTo(0, -0.94 * r);
          ctx.lineTo(0.55 * r, 0);
          ctx.lineTo(0, 0.94 * r);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, r * 0.42, 0, TAU);
          ctx.fill();
        }
        ctx.restore();
      }

      ctx.globalAlpha = 1;
      const enter = 1 - (1 - lin(t, 1.255, 1.65)) ** 3;
      const move = ease(t, 1.87, 2.62);
      const wordW = spot.offsetWidth || 320;
      const wordH = spot.offsetHeight || 72;
      const targetLeft = station?.left ?? 40;
      const targetTop = station?.top ?? 16;
      const targetW = station?.width || 136;
      const targetH = station?.height || 32;
      const scale1 = targetW / wordW;
      const x = mix(width * 0.5, targetLeft + targetW / 2, move);
      const y = mix(height * 0.5 + 12 * scaleRatio * (1 - enter), targetTop + targetH / 2, move);
      spot.style.opacity = String(smooth(t, 1.35, 1.585) * (1 - smooth(t, 2.51, 2.62)));
      const scale = mix(0.92 + 0.08 * enter + 0.01 * sin(enter * PI), scale1, move);
      spot.style.transform = `translate3d(${x - wordW / 2}px,${y - wordH / 2}px,0) scale(${scale})`;
      const mascotImg = spot.firstElementChild as HTMLElement | null;
      if (mascotImg) {
        mascotImg.style.transform = `rotate(${-13 * (1 - enter)}deg)`;
      }

      if (t > 1.24 && t < 1.88) {
        const f = sin(PI * lin(t, 1.24, 1.88));
        shine(720 - wordW / 2 / Math.max(0.2, scaleRatio) + 23, 405 - 29, 16 * f, '#9475fa', f, 0.22);
        shine(720 + wordW / 2 / Math.max(0.2, scaleRatio) + 9, 405 - 17, 8 * f, '#f19e60', f, -0.2);
      }

      const reveal = smooth(t, 2.035, 2.58);
      layer.style.backgroundColor = `rgba(250,249,247,${1 - reveal})`;
      if (dock) dock.style.opacity = String(smooth(t, 2.53, 2.63));
      if (stack) {
        stack.style.opacity = String(smooth(t, 2.04, 2.56));
        stack.style.transform = `translate3d(${-22 * (1 - reveal)}px,0,0)`;
      }
      if (leaf) {
        const open = 1 - (1 - lin(t, 2.08, 2.74)) ** 3;
        leaf.style.transform = `translate3d(0,${(1 - open) * 46}px,0) rotate(${(1 - open) * -6}deg)`;
        leaf.style.opacity = String(clamp(open * 1.45));
      }
    };

    const cleanupAnimation = () => {
      abortController.abort();
      active = false;
      renderFrameRef.current = null;
      closeRef.current = null;
      for (const el of [dock, stack, leaf]) {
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

    const fontsReady = document.fonts?.ready ?? Promise.resolve();
    void Promise.race([fontsReady, delay(350, abortController.signal)]).then(() => {
      if (active) {
        resize();
        setReady(true);
      }
    });
    void delay(4900, abortController.signal).then(() => {
      if (active) close();
    });

    return cleanupAnimation;
  }, []);

  useAnimationFrame(running && ready, (_dt, elapsedSeconds) => {
    if (elapsedSeconds >= 2.76) {
      closeRef.current?.();
      return;
    }
    renderFrameRef.current?.(elapsedSeconds);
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
      <div id="word" ref={wordRef} className="prism-word">
        <img alt="" src="/mascot/icon.svg" />
        <span>ADR Note</span>
      </div>
      <canvas ref={canvasRef} />
    </div>
  );
};
