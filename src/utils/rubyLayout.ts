export interface RubyRectGeometry {
  left: number;
  right: number;
  width: number;
}

export interface RubyLabelLayoutInput {
  containerRect: RubyRectGeometry;
  baseRect: Pick<RubyRectGeometry, 'left'>;
  nextBaseLeft?: number;
  naturalWidth: number;
  zoom: number;
  previousRightEdge: number;
}

export interface RubyLabelLayout {
  left: number;
  maxWidth: number | null;
  rightEdge: number;
}

function normalizedZoom(zoom: number): number {
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

export function toRubyCssPixels(visualPixels: number, zoom: number): number {
  return visualPixels / normalizedZoom(zoom);
}

export function getRubyNaturalWidth(scrollWidth: number, rectWidth: number, zoom: number): number {
  return Math.max(scrollWidth, toRubyCssPixels(rectWidth, zoom));
}

export function calculateRubyLabelLayout({
  containerRect,
  baseRect,
  nextBaseLeft,
  naturalWidth,
  zoom,
  previousRightEdge,
}: RubyLabelLayoutInput): RubyLabelLayout {
  const containerWidth = toRubyCssPixels(containerRect.width, zoom);
  const baseLeft = toRubyCssPixels(baseRect.left - containerRect.left, zoom);
  const hardRight = typeof nextBaseLeft === 'number'
    ? toRubyCssPixels(nextBaseLeft - containerRect.left, zoom) - 10
    : containerWidth - 8;
  let placedLeft = baseLeft;

  if (placedLeft + naturalWidth > hardRight) {
    const overflow = placedLeft + naturalWidth - hardRight;
    const freeLeft = Math.max(0, placedLeft - previousRightEdge);
    placedLeft -= Math.min(overflow, freeLeft, 120);
  }
  if (placedLeft < previousRightEdge) placedLeft = previousRightEdge;

  const availableWidth = Math.max(30, hardRight - placedLeft);
  return {
    left: Math.round(placedLeft - baseLeft),
    maxWidth: naturalWidth > availableWidth ? Math.floor(availableWidth) : null,
    rightEdge: placedLeft + Math.min(naturalWidth, availableWidth) + 10,
  };
}
