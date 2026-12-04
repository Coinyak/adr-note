import type { EditQuestionItem, LiteratureItem } from '../types/adr';
import { isLinkOnlyLiteratureItem } from '../utils/drugQuery';
import { safeMedicalSourceUrl } from '../utils/medicalSources';

const seriousness = {
  label: 'FDA 중대성 기준',
  url: 'https://www.fda.gov/safety/reporting-serious-problems-fda/what-serious-adverse-event/',
};
const causality = {
  label: 'WHO-UMC 인과성 평가',
  url: 'https://www.who.int/publications/m/item/WHO-causality-assessment',
};
const drugSearch = {
  label: '식약처 의약품 검색 안내',
  url: 'https://nedrug.mfds.go.kr/',
};
const healthTopics = {
  label: 'MedlinePlus 의학 주제 안내',
  url: 'https://medlineplus.gov/healthtopics.html',
};

const causalitySlots = new Set([
  'attribution', 'withdrawal', 'dechallenge', 'dechallenge_result', 'rechallenge',
  'exposure', 'alternative_cause', 'onset', 'drug_action',
]);

function normalizedDrug(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function QuestionSourceLinks({ item, evidence = [] }: {
  item: EditQuestionItem;
  evidence?: LiteratureItem[];
}) {
  const reference = item.slot === 'sae' ? seriousness
    : causalitySlots.has(item.slot ?? '') ? causality
    : item.targetDrug ? drugSearch : healthTopics;
  const drugs = new Set((item.targetDrug ?? '').split(',').map(normalizedDrug).filter(Boolean));
  const matchingRecord = evidence.find(record => drugs.has(normalizedDrug(record.drug))
    && !isLinkOnlyLiteratureItem(record) && record.quote.trim() && safeMedicalSourceUrl(record.url));

  const matchingUrl = safeMedicalSourceUrl(matchingRecord?.url);

  return (
    <div className="eq-source-links">
      <a href={reference.url} target="_blank" rel="noopener noreferrer">{reference.label}</a>
      {matchingRecord && matchingUrl && (
        <a href={matchingUrl} target="_blank" rel="noopener noreferrer">
          관련 문헌 · {matchingRecord.sourceLabel.replace(/\s*↗$/, '').trim()}
        </a>
      )}
    </div>
  );
}
