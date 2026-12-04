import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { QuestionSourceLinks } from '../components/QuestionSourceLinks';
import type { EditQuestionItem, LiteratureItem } from '../types/adr';

const question: EditQuestionItem = {
  id: 'synthetic', question: '가상약 A 중단 뒤 발진이 호전됐나요?', options: [],
  targetDrug: '가상약 A', targetAdr: '발진', slot: 'dechallenge_result',
};
const article: LiteratureItem = {
  drug: '가상약 A', role: '의심약', status: '학술 문헌', quote: '합성 문헌',
  sourceLabel: 'PubMed 12345678', url: 'https://pubmed.ncbi.nlm.nih.gov/12345678/',
};

it('shows the relevant official method and only resolved matching articles', () => {
  render(<QuestionSourceLinks item={question} evidence={[
    article,
    { ...article, drug: '가상약 B', url: 'https://pubmed.ncbi.nlm.nih.gov/98765432/' },
    { ...article, url: 'https://pubmed.ncbi.nlm.nih.gov/99999999/?name=합성환자' },
  ]} />);
  expect(screen.getByRole('link', { name: 'WHO-UMC 인과성 평가' })).toHaveAttribute('href', 'https://www.who.int/publications/m/item/WHO-causality-assessment');
  expect(screen.getByRole('link', { name: '관련 문헌 · PubMed 12345678' })).toHaveAttribute('href', article.url);
  expect(screen.getAllByRole('link')).toHaveLength(2);
});

it('links a seriousness question to the actual criterion without attaching the case text', () => {
  render(<QuestionSourceLinks item={{ ...question, slot: 'sae', evidenceQuote: '합성 환자 기록' }} />);
  expect(screen.getByRole('link', { name: 'FDA 중대성 기준' })).toHaveAttribute('href', 'https://www.fda.gov/safety/reporting-serious-problems-fda/what-serious-adverse-event/');
});
