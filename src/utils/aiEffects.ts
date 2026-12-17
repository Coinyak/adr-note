import type { AiAuraIntensity, AiAuraStyle, DeskTheme, UiSettings } from '../types/adr';
import { DEFAULT_ORIGIN_TRANSITION, normalizeOriginTransition } from './originTransition';
import { applyAuraEdgeFeather } from './auraFeather';

export { ORIGIN_TRANSITION_OPTIONS } from './originTransition';

export type AuraActivity = 'answer' | 'draft' | 'edit' | 'review';

/** A4 문서 내용을 직접 작성·첨삭·리뷰할 때만 용지 아우라를 활성화한다(가벼운 채팅·읽기 전용 답변 제외). */
export function isDocumentAuraActivity(activity?: AuraActivity | null): boolean {
  return activity === 'draft' || activity === 'edit' || activity === 'review';
}

export interface AuraRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AuraStyleOption {
  id: AiAuraStyle;
  label: string;
  badge?: string;
  description: string;
}

export const DEFAULT_UI_SETTINGS: UiSettings = {
  aiAuraStyle: 'mist',
  aiAuraIntensity: 'subtle',
  originTransition: DEFAULT_ORIGIN_TRANSITION,
};

export const AI_AURA_STYLE_OPTIONS: readonly AuraStyleOption[] = [
  {
    id: 'mist',
    label: '오로라 안개 + 3D 입자',
    badge: '추천',
    description: '부드러운 프리즘 안개와 3D 미세 입자가 용지 주변을 은은하게 감쌉니다.',
  },
  {
    id: 'shards',
    label: '3D 프리즘 파편',
    description: '투명한 결정 파편이 회전하며 반사광과 옅은 안개 잔상을 남깁니다.',
  },
  {
    id: 'wave',
    label: '3D 파티클 물결',
    description: '입자들이 물결 파동 곡면을 타고 앞뒤 원근으로 흐릅니다.',
  },
  {
    id: 'off',
    label: '끄기 (최소 표시)',
    description: '용지 주변 효과 없이 상단 상태 표시만 간단히 보여 줍니다.',
  },
];

export const AI_AURA_INTENSITY_OPTIONS: ReadonlyArray<{ id: AiAuraIntensity; label: string }> = [
  { id: 'subtle', label: '세련됨' },
  { id: 'vivid', label: '선명함' },
];

export const DESK_THEME_OPTIONS: ReadonlyArray<{ id: DeskTheme; label: string; swatch: string }> = [
  { id: 'clean', label: '글래스', swatch: '#eef0f6' },
];

/** 저장된 화면·효과 설정을 정규화하고 알 수 없는 값은 기본값으로 되돌린다. */
export function normalizeUiSettings(saved?: Partial<UiSettings> | null): UiSettings {
  const aiAuraStyle: AiAuraStyle =
    saved?.aiAuraStyle === 'mist' ||
    saved?.aiAuraStyle === 'shards' ||
    saved?.aiAuraStyle === 'wave' ||
    saved?.aiAuraStyle === 'off'
      ? saved.aiAuraStyle
      : DEFAULT_UI_SETTINGS.aiAuraStyle;
  const aiAuraIntensity: AiAuraIntensity =
    saved?.aiAuraIntensity === 'vivid' ? 'vivid' : DEFAULT_UI_SETTINGS.aiAuraIntensity;
  const originTransition = normalizeOriginTransition(saved?.originTransition);
  return { aiAuraStyle, aiAuraIntensity, originTransition };
}

/** 저장된 배경 테마 값을 단일 글래스 테마(`clean`)로 안전하게 정규화한다. */
export function normalizeDeskTheme(saved?: unknown): DeskTheme | null {
  return saved === 'clean' || saved === 'warm' || saved === 'sage' ? 'clean' : null;
}

const AURA_PALETTES: Record<AuraActivity, ReadonlyArray<readonly [number, number, number]>> = {
  review: [
    [96, 165, 250],
    [167, 139, 250],
    [244, 114, 182],
    [251, 191, 36],
    [52, 211, 153],
    [56, 189, 248],
  ],
  edit: [
    [45, 212, 191],
    [56, 189, 248],
    [129, 140, 248],
    [192, 132, 252],
    [244, 114, 182],
    [96, 165, 250],
  ],
  draft: [
    [56, 189, 248],
    [139, 92, 246],
    [236, 72, 153],
    [251, 146, 60],
    [250, 204, 21],
    [52, 211, 153],
  ],
  answer: [
    [129, 140, 248],
    [56, 189, 248],
    [244, 114, 182],
    [52, 211, 153],
    [251, 191, 36],
    [167, 139, 250],
  ],
};

/** 활동 단계에 맞는 부드러운 무지개 프리즘 색상을 위상(0~1)으로 보간한다. */
export function sampleAuraColor(activity: AuraActivity, u: number, alpha: number): string {
  const palette = AURA_PALETTES[activity];
  const n = palette.length;
  const wrapped = (((u % 1) + 1) % 1) * n;
  const i0 = Math.floor(wrapped) % n;
  const i1 = (i0 + 1) % n;
  const frac = wrapped - Math.floor(wrapped);
  const r = Math.round(palette[i0][0] + (palette[i1][0] - palette[i0][0]) * frac);
  const g = Math.round(palette[i0][1] + (palette[i1][1] - palette[i0][1]) * frac);
  const b = Math.round(palette[i0][2] + (palette[i1][2] - palette[i0][2]) * frac);
  const safeAlpha = Math.max(0, Math.min(1, alpha));
  return `rgba(${r},${g},${b},${safeAlpha.toFixed(3)})`;
}

/** 사각형 둘레 위상(0~1)에 해당하는 좌표와 바깥쪽 법선 벡터를 계산한다. */
export function perimeterPoint(
  u: number,
  rect: AuraRect,
  pad = 0,
): { x: number; y: number; nx: number; ny: number } {
  const x0 = rect.x - pad;
  const y0 = rect.y - pad;
  const w = Math.max(1, rect.w + pad * 2);
  const h = Math.max(1, rect.h + pad * 2);
  const perim = 2 * (w + h);
  let d = (((u % 1) + 1) % 1) * perim;
  if (d < w) return { x: x0 + d, y: y0, nx: 0, ny: -1 };
  d -= w;
  if (d < h) return { x: x0 + w, y: y0 + d, nx: 1, ny: 0 };
  d -= h;
  if (d < w) return { x: x0 + w - d, y: y0 + h, nx: 0, ny: 1 };
  d -= w;
  return { x: x0, y: y0 + h - d, nx: -1, ny: 0 };
}

interface MistParticle {
  u: number;
  speed: number;
  zPhase: number;
  radial: number;
  size: number;
  phase: number;
  hueOffset: number;
}

interface PrismShard {
  u: number;
  speed: number;
  zPhase: number;
  radial: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  size: number;
  sides: number;
  hueOffset: number;
}

interface WaveDot {
  r: number;
  c: number;
  seed: number;
}

export interface AuraPools {
  mistParticles: MistParticle[];
  shards: PrismShard[];
  waveDots: WaveDot[];
  waveCols: number;
  waveRows: number;
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 프레임 간 상태가 흔들리지 않도록 결정론적 시드로 입자·파편·물결 풀을 생성한다. */
export function createAuraPools(densityScale = 1): AuraPools {
  const rand = createSeededRng(0x5a4d7b21);
  const scale = Math.max(0.35, Math.min(1.5, densityScale));
  const mistCount = Math.max(24, Math.round(80 * scale));
  const shardCount = Math.max(18, Math.round(50 * scale));
  const waveCols = Math.max(18, Math.round(34 * scale));
  const waveRows = Math.max(3, Math.round(5 * Math.min(1, scale + 0.15)));

  const mistParticles: MistParticle[] = Array.from({ length: mistCount }, (_, i) => ({
    u: i / mistCount,
    speed: 0.012 + (i % 7) * 0.0028,
    zPhase: (rand() * 2 - 1) * 3,
    radial: (rand() - 0.35) * 32,
    size: 1.4 + rand() * 3.0,
    phase: rand() * Math.PI * 2,
    hueOffset: rand(),
  }));

  const shards: PrismShard[] = Array.from({ length: shardCount }, (_, i) => ({
    u: i / shardCount,
    speed: 0.018 + (i % 6) * 0.004,
    zPhase: rand() * 2 - 1,
    radial: (rand() - 0.3) * 36,
    rx: rand() * Math.PI * 2,
    ry: rand() * Math.PI * 2,
    rz: rand() * Math.PI * 2,
    vrx: (rand() - 0.5) * 1.8,
    vry: (rand() - 0.5) * 2.1,
    vrz: (rand() - 0.5) * 1.4,
    size: 4 + rand() * 6.2,
    sides: i % 3 === 0 ? 3 : 4,
    hueOffset: rand(),
  }));

  const waveDots: WaveDot[] = [];
  for (let r = 0; r < waveRows; r += 1) {
    for (let c = 0; c < waveCols; c += 1) {
      waveDots.push({ r, c, seed: ((r * 31 + c * 17) % 100) / 100 });
    }
  }

  return { mistParticles, shards, waveDots, waveCols, waveRows };
}

function drawAuroraMist(
  ctx: CanvasRenderingContext2D,
  rect: AuraRect,
  t: number,
  activity: AuraActivity,
  vivid: boolean,
  intensityMul: number,
): void {
  const blobs = 10;
  ctx.save();
  for (let i = 0; i < blobs; i += 1) {
    const u = i / blobs + t * 0.032 + Math.sin(t * 0.6 + i) * 0.015;
    const p = perimeterPoint(u, rect, 6 + Math.sin(t * 1.1 + i * 1.7) * 11);
    const radius = Math.max(24, (68 + Math.sin(t * 0.9 + i * 2.3) * 20) * (vivid ? 1.18 : 1.0));
    const aCore = (vivid ? 0.42 : 0.27) * intensityMul;
    const aMid = (vivid ? 0.18 : 0.11) * intensityMul;
    const grad = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, radius);
    grad.addColorStop(0, sampleAuraColor(activity, u + t * 0.04, aCore));
    grad.addColorStop(0.45, sampleAuraColor(activity, u + 0.12 + t * 0.04, aMid));
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawBokehParticle(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  r: number,
  u: number,
  alpha: number,
  activity: AuraActivity,
): void {
  const haloRadius = Math.max(1.5, r * 3.8);
  const halo = ctx.createRadialGradient(px, py, 0, px, py, haloRadius);
  halo.addColorStop(0, sampleAuraColor(activity, u, Math.min(0.95, alpha)));
  halo.addColorStop(0.45, sampleAuraColor(activity, u + 0.09, alpha * 0.34));
  halo.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(px, py, haloRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = `rgba(255,255,255,${Math.min(0.95, alpha * 0.92).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(px, py, Math.max(0.6, r * 0.55), 0, Math.PI * 2);
  ctx.fill();
}

function drawMistFrame(
  backCtx: CanvasRenderingContext2D | null,
  frontCtx: CanvasRenderingContext2D | null,
  rect: AuraRect,
  t: number,
  activity: AuraActivity,
  vivid: boolean,
  pools: AuraPools,
): void {
  if (backCtx) drawAuroraMist(backCtx, rect, t, activity, vivid, 1.0);
  if (frontCtx) {
    frontCtx.save();
    for (let i = 0; i < 6; i += 1) {
      const u = i / 6 - t * 0.022;
      const p = perimeterPoint(u, rect, -4);
      const rad = Math.max(20, 52 + Math.sin(t * 1.2 + i) * 14);
      const grad = frontCtx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
      grad.addColorStop(0, sampleAuraColor(activity, u + t * 0.06, vivid ? 0.2 : 0.12));
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      frontCtx.fillStyle = grad;
      frontCtx.beginPath();
      frontCtx.arc(p.x, p.y, rad, 0, Math.PI * 2);
      frontCtx.fill();
    }
    frontCtx.restore();
  }

  for (const p of pools.mistParticles) {
    const u = p.u + t * p.speed;
    const z = Math.sin(t * 0.7 + p.phase + p.zPhase);
    const persp = 1.65 / (2.1 - z * 0.75);
    const waveOut = p.radial + Math.sin(t * 1.9 + p.phase) * 14 * persp;
    const pt = perimeterPoint(u, rect, waveOut);
    const px = pt.x + Math.cos(t * 1.3 + p.phase) * 6 * persp;
    const py = pt.y + Math.sin(t * 1.5 + p.phase) * 6 * persp;
    const r = Math.max(0.9, p.size * persp);
    const alpha = (0.28 + (z + 1) * 0.34) * (vivid ? 1.15 : 0.9);
    const targetCtx = z > 0.05 ? frontCtx ?? backCtx : backCtx ?? frontCtx;
    if (targetCtx) drawBokehParticle(targetCtx, px, py, r, u + p.hueOffset * 0.3, alpha, activity);
  }
}

function drawShardsFrame(
  backCtx: CanvasRenderingContext2D | null,
  frontCtx: CanvasRenderingContext2D | null,
  rect: AuraRect,
  t: number,
  activity: AuraActivity,
  vivid: boolean,
  pools: AuraPools,
): void {
  if (backCtx) drawAuroraMist(backCtx, rect, t, activity, vivid, 0.78);
  const projected = pools.shards
    .map((s) => ({
      s,
      u: s.u + t * s.speed,
      z: Math.sin(t * 0.85 + s.u * Math.PI * 4 + s.zPhase),
    }))
    .sort((a, b) => a.z - b.z);

  for (const { s, u, z } of projected) {
    const ctx = z > 0 ? frontCtx ?? backCtx : backCtx ?? frontCtx;
    if (!ctx) continue;
    const persp = 1.6 / (2.05 - z * 0.8);
    const pad = s.radial + Math.sin(t * 1.6 + s.u * 12) * 14;
    const pt = perimeterPoint(u, rect, pad);
    const cx = pt.x + pt.nx * Math.sin(t * 2 + s.rx) * 6;
    const cy = pt.y + pt.ny * Math.cos(t * 2 + s.ry) * 6;
    const rx = s.rx + t * s.vrx;
    const ry = s.ry + t * s.vry;
    const rz = s.rz + t * s.vrz;
    const rad = Math.max(2, s.size * persp);

    const verts: Array<[number, number]> = [];
    for (let k = 0; k < s.sides; k += 1) {
      const ang = (k / s.sides) * Math.PI * 2 + (s.sides === 4 ? Math.PI / 4 : 0);
      const vx = Math.cos(ang) * rad;
      const vy = Math.sin(ang) * rad * (s.sides === 4 ? 0.62 : 1.0);
      const y1 = vy * Math.cos(rx);
      const z1 = vy * Math.sin(rx);
      const x2 = vx * Math.cos(ry) + z1 * Math.sin(ry);
      const fx = x2 * Math.cos(rz) - y1 * Math.sin(rz);
      const fy = x2 * Math.sin(rz) + y1 * Math.cos(rz);
      verts.push([cx + fx, cy + fy]);
    }

    const glint = Math.abs(Math.cos(rx) * Math.cos(ry));
    const alpha = (0.26 + (z + 1) * 0.28 + glint * 0.25) * (vivid ? 1.15 : 0.9);
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad * 2.5);
    glow.addColorStop(0, sampleAuraColor(activity, u + s.hueOffset * 0.25, alpha * 0.45));
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, rad * 2.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(verts[0][0], verts[0][1]);
    for (let k = 1; k < verts.length; k += 1) ctx.lineTo(verts[k][0], verts[k][1]);
    ctx.closePath();

    const last = verts[verts.length - 1];
    const grad = ctx.createLinearGradient(verts[0][0], verts[0][1], last[0], last[1]);
    grad.addColorStop(0, sampleAuraColor(activity, u + t * 0.08, Math.min(0.88, alpha)));
    grad.addColorStop(0.5, `rgba(255,255,255,${Math.min(0.9, 0.35 + glint * 0.55).toFixed(3)})`);
    grad.addColorStop(1, sampleAuraColor(activity, u + 0.18 + t * 0.08, Math.min(0.85, alpha * 0.8)));
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = `rgba(255,255,255,${(0.35 + glint * 0.5).toFixed(3)})`;
    ctx.lineWidth = 0.7;
    ctx.stroke();
  }
}

function drawWaveFrame(
  backCtx: CanvasRenderingContext2D | null,
  frontCtx: CanvasRenderingContext2D | null,
  rect: AuraRect,
  t: number,
  activity: AuraActivity,
  vivid: boolean,
  pools: AuraPools,
): void {
  if (backCtx) drawAuroraMist(backCtx, rect, t, activity, vivid, 0.9);
  const colsDenom = Math.max(1, pools.waveCols - 1);
  const rowsDenom = Math.max(1, pools.waveRows - 1);
  const bands = [
    { baseY: rect.y + 8, amp: 14, dir: 1 },
    { baseY: rect.y + rect.h - 6, amp: 15, dir: -1 },
  ];

  for (const band of bands) {
    const projected = pools.waveDots.map((d) => {
      const nx = d.c / colsDenom;
      const nz = (d.r / rowsDenom) * 2 - 1;
      const xWorld = rect.x - 24 + nx * (rect.w + 48);
      const waveY =
        Math.sin(nx * Math.PI * 3.0 - t * 2.1 * band.dir + nz * 1.4) * band.amp +
        Math.cos(nx * Math.PI * 5.2 + t * 1.4 + nz * 2.1) * (band.amp * 0.42);
      const zDepth = nz * 0.8 + Math.sin(nx * Math.PI * 2.4 - t * 1.7) * 0.35;
      const persp = 1.55 / (2.05 - zDepth * 0.7);
      const edgeFade = Math.sin(nx * Math.PI);
      return {
        px: xWorld,
        py: band.baseY + waveY * persp + nz * 10,
        z: zDepth,
        u: nx * 0.85 + t * 0.08 + d.r * 0.06,
        alpha: edgeFade * (0.28 + (zDepth + 1) * 0.35) * (vivid ? 1.2 : 0.92),
        size: (1.5 + d.seed * 1.7) * persp,
      };
    });
    projected.sort((a, b) => a.z - b.z);
    for (const pt of projected) {
      const ctx = pt.z > 0.05 ? frontCtx ?? backCtx : backCtx ?? frontCtx;
      if (ctx) drawBokehParticle(ctx, pt.px, pt.py, pt.size, pt.u, pt.alpha, activity);
    }
  }
}

export interface RenderAuraFrameParams {
  backCtx: CanvasRenderingContext2D | null;
  frontCtx: CanvasRenderingContext2D | null;
  width: number;
  height: number;
  rect: AuraRect;
  time: number;
  style: AiAuraStyle;
  intensity: AiAuraIntensity;
  activity: AuraActivity;
  pools: AuraPools;
}

/** 캔버스 2D 컨텍스트를 안전하게 가져오며, jsdom 미구현 환경에서는 null을 반환한다. */
export function getCanvas2dContext(canvas: HTMLCanvasElement | null): CanvasRenderingContext2D | null {
  if (!canvas) return null;
  if (
    typeof navigator !== 'undefined' &&
    /jsdom/i.test(navigator.userAgent) &&
    typeof HTMLCanvasElement !== 'undefined' &&
    canvas.getContext === HTMLCanvasElement.prototype.getContext
  ) {
    return null;
  }
  try {
    return canvas.getContext('2d');
  } catch {
    return null;
  }
}

/** A4 용지 앞·뒤 캔버스에 선택된 3D 무지개 안개/파편/물결 한 프레임을 그린다. */
export function renderAuraFrame({
  backCtx,
  frontCtx,
  width,
  height,
  rect,
  time,
  style,
  intensity,
  activity,
  pools,
}: RenderAuraFrameParams): void {
  if (backCtx) backCtx.clearRect(0, 0, width, height);
  if (frontCtx) frontCtx.clearRect(0, 0, width, height);
  if (style === 'off' || width <= 0 || height <= 0 || rect.w <= 0 || rect.h <= 0) return;
  const vivid = intensity === 'vivid';
  if (style === 'mist') {
    drawMistFrame(backCtx, frontCtx, rect, time, activity, vivid, pools);
  } else if (style === 'shards') {
    drawShardsFrame(backCtx, frontCtx, rect, time, activity, vivid, pools);
  } else {
    drawWaveFrame(backCtx, frontCtx, rect, time, activity, vivid, pools);
  }
  applyAuraEdgeFeather(backCtx, width, height);
  applyAuraEdgeFeather(frontCtx, width, height);
}
