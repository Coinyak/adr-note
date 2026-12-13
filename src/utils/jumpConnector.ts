import type { ChatFieldJump } from '../types/adr';

export interface JumpConnectorGeometry {
  points: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export function findJumpTargetElement(jump: ChatFieldJump): HTMLElement | null {
  const sheet = document.getElementById('a4Sheet');
  if (!sheet) return null;
  if (jump.targetTestId) {
    const byTestId = sheet.querySelector<HTMLElement>(`[data-testid="${jump.targetTestId}"]`);
    if (byTestId) return byTestId;
  }
  const controls = Array.from(
    sheet.querySelectorAll<HTMLElement>(
      'input[aria-label], textarea[aria-label], select[aria-label], [contenteditable="true"][aria-label]',
    ),
  );
  const wantedLabels =
    jump.targetAriaLabel === '상세내용' ? ['상세내용', '쓰기 원문'] : [jump.targetAriaLabel];
  const target = controls.find((el) => wantedLabels.includes(el.getAttribute('aria-label') || ''));
  if (target && target.style.display !== 'none') return target;
  if (jump.targetAriaLabel === '상세내용') {
    return sheet.querySelector<HTMLElement>('[data-testid="ruby-inline-editor"]');
  }
  const buttons = Array.from(sheet.querySelectorAll<HTMLButtonElement>('button'));
  const fallbackText = jump.targetAriaLabel.startsWith('이상반응')
    ? '+ 이상반응 행 추가'
    : jump.targetAriaLabel.startsWith('의심약')
      ? '+ 의심약 추가'
      : jump.targetAriaLabel === '환자 정보'
        ? '+ 항목 추가'
        : '';
  if (fallbackText) {
    return (
      buttons.find((btn) => btn.textContent?.trim() === fallbackText) ??
      (fallbackText === '+ 항목 추가' ? buttons.find((btn) => btn.textContent?.trim() === '+ 환자 정보') : undefined) ??
      null
    );
  }
  return null;
}

/**
 * 분석 패널의 위치 핀 버튼과 A4 대상 칸을 한 번만 꺾이는 직선 점선으로 연결하는 좌표를 계산한다.
 */
export function computeSingleBendConnector(
  sourceRect: DOMRectReadOnly,
  targetRect: DOMRectReadOnly,
): JumpConnectorGeometry | null {
  if (
    (sourceRect.width === 0 && sourceRect.height === 0) ||
    (targetRect.width === 0 && targetRect.height === 0)
  ) {
    return null;
  }
  const startX = Math.round(sourceRect.left);
  const startY = Math.round((sourceRect.top + sourceRect.bottom) / 2);
  const endX = Math.round(targetRect.right);
  const endY = Math.round((targetRect.top + targetRect.bottom) / 2);
  const points =
    Math.abs(startY - endY) <= 2
      ? `${startX},${startY} ${endX},${endY}`
      : `${startX},${startY} ${endX},${startY} ${endX},${endY}`;
  return { points, startX, startY, endX, endY };
}
