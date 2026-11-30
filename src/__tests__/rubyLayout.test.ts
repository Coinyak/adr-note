import { describe, expect, test } from 'vitest';
import { calculateRubyLabelLayout, getRubyNaturalWidth } from '../utils/rubyLayout';

describe('ruby suggestion layout units', () => {
  test.each([1, 0.7, 1.5, 2])('uses CSS pixels for zoomed geometry at %sx', (zoom) => {
    const layout = calculateRubyLabelLayout({
      containerRect: {
        left: 100 * zoom,
        right: 500 * zoom,
        width: 400 * zoom,
      },
      baseRect: { left: 220 * zoom },
      nextBaseLeft: 400 * zoom,
      naturalWidth: 260,
      zoom,
      previousRightEdge: 150,
    });

    expect(layout).toMatchObject({
      left: 30,
      maxWidth: 140,
      rightEdge: 300,
    });
  });

  test('does not compare scrollWidth CSS pixels with a zoomed rect width', () => {
    expect(getRubyNaturalWidth(180, 300, 1.5)).toBe(200);
    expect(getRubyNaturalWidth(240, 140, 0.7)).toBe(240);
  });
});
