import type { OriginTransitionStyle } from '../types/adr';

export const DEFAULT_ORIGIN_TRANSITION: OriginTransitionStyle = 'deck';

export interface OriginTransitionOption {
  id: OriginTransitionStyle;
  label: string;
  badge?: string;
  description: string;
}

export const ORIGIN_TRANSITION_OPTIONS: readonly OriginTransitionOption[] = [
  {
    id: 'deck',
    label: '카드 덱 스윕 & 착지',
    badge: '기본',
    description: '기존 용지가 왼쪽으로 빠져 뒤로 물러나고 새 용지가 위에서 안착합니다.',
  },
  {
    id: 'peel',
    label: '종이 넘김 와이프',
    description: '회전 없이 책장 커튼처럼 부드럽게 덮으며 이동 경계에 소프트 그림자를 남깁니다.',
  },
  {
    id: 'slide',
    label: '양방향 패럴랙스 슬라이드',
    description: '앞면과 원문이 좌우 대칭으로 부드럽게 교차합니다.',
  },
  {
    id: 'lift',
    label: '수직 리프트 & 착지',
    description: '좌우 이동 없이 기존 장이 가라앉고 새 장이 위에서 내려앉습니다.',
  },
  {
    id: 'hinge',
    label: '책등 소프트 힌지',
    description: '왼쪽 책등을 축으로 18°만 절제되게 넘깁니다.',
  },
];

/** 저장된 원문 전환 모션 값을 알려진 값으로 정규화하고 없으면 기본값을 쓴다. */
export function normalizeOriginTransition(saved?: unknown): OriginTransitionStyle {
  return saved === 'deck' ||
    saved === 'peel' ||
    saved === 'slide' ||
    saved === 'lift' ||
    saved === 'hinge'
    ? saved
    : DEFAULT_ORIGIN_TRANSITION;
}
