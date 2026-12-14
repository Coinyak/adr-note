import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { ChatMarkdown } from '../components/ChatMarkdown';

test('ChatMarkdown preserves ordered list numbering after nested alternative-candidate bullets', () => {
  const markdown = [
    '1. **당뇨** → 당뇨병 (10012601) | Diabetes mellitus',
    '   - 다른 후보: 당뇨 (10018473) | Glycosuria',
    '2. **가려움증** → 가려움 (10023084) | Itching',
  ].join('\n');

  const { container } = render(<ChatMarkdown text={markdown} />);
  const orderedLists = Array.from(container.querySelectorAll('ol'));
  expect(orderedLists).toHaveLength(2);
  expect(orderedLists[0]).not.toHaveAttribute('start');
  expect(orderedLists[1]).toHaveAttribute('start', '2');
  });
