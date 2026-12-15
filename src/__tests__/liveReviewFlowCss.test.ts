import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

describe('작업 로그 드로어 표면', () => {
  test('펼친 드로어는 불투명 흰색이고 접힌 상태 캡슐은 투명 글래스를 유지한다', () => {
    const componentCss = read('../components/LiveReviewFlow.css');
    const glassCss = read('../styles/glass.css');

    const drawerBlock = componentCss.slice(componentCss.indexOf('.live-review-flow__drawer'));
    expect(drawerBlock).toMatch(/background:\s*#ffffff/);

    const glassDrawer = glassCss.slice(glassCss.indexOf('.live-review-flow__drawer'));
    expect(glassDrawer.slice(0, 400)).toMatch(/background:\s*#ffffff/);
    expect(glassDrawer.slice(0, 400)).not.toMatch(/backdrop-filter:\s*blur/);
    // 접힌 바는 투명·반투명 글래스로 남는다.
    const dockStart = glassCss.indexOf('.chat-mascot-dock:has(.live-review-flow)');
    const dockEnd = glassCss.indexOf('.live-review-flow__drawer', dockStart);
    expect(glassCss.slice(dockStart, dockEnd)).not.toMatch(/background:\s*#ffffff/);
    // 강제 색상 모드에서는 시스템 Canvas 색을 그대로 쓴다.
    expect(glassCss).toMatch(/@media \(forced-colors: active\)[\s\S]*live-review-flow__drawer/);
  });
});
