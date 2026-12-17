export const AURA_EDGE_FEATHER = 52;

/** 캔버스 외곽의 안개·입자가 사각 경계에서 잘리지 않도록 수평·수직 알파를 소프트 페더한다. */
export function applyAuraEdgeFeather(
  ctx: CanvasRenderingContext2D | null,
  width: number,
  height: number,
): void {
  if (!ctx) return;
  const feather = Math.min(AURA_EDGE_FEATHER, width / 2, height / 2);
  if (feather <= 0) return;
  const fade = feather / width;
  const fadeY = feather / height;
  const horizontal = ctx.createLinearGradient(0, 0, width, 0);
  horizontal.addColorStop(0, 'rgba(0,0,0,0)');
  horizontal.addColorStop(fade, 'rgba(0,0,0,1)');
  horizontal.addColorStop(1 - fade, 'rgba(0,0,0,1)');
  horizontal.addColorStop(1, 'rgba(0,0,0,0)');
  const vertical = ctx.createLinearGradient(0, 0, 0, height);
  vertical.addColorStop(0, 'rgba(0,0,0,0)');
  vertical.addColorStop(fadeY, 'rgba(0,0,0,1)');
  vertical.addColorStop(1 - fadeY, 'rgba(0,0,0,1)');
  vertical.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = horizontal;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = vertical;
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = 'source-over';
  ctx.restore();
}
