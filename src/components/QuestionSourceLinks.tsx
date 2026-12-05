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

const causalitySlots = new Set([
  'attribution', 'withdrawal', 'dechallenge', 'dechallenge_result', 'rechallenge',
  'exposure', 'alternative_cause', 'onset', 'drug_action',
]);

function normalizedDrug(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function referenceFor(slot?: string) {
  if (slot === 'sae') return seriousness;
  return causalitySlots.has(slot ?? '') ? causality : undefined;
}

export function QuestionSourceLinks({ item, evidence = [] }: {
  item: EditQuestionItem;
  evidence?: LiteratureItem[];
}) {
  const reference = referenceFor(item.slot);
  const referenceUrl = safeMedicalSourceUrl(reference?.url);
  const drugs = new Set((item.targetDrug ?? '').split(',').map(normalizedDrug).filter(Boolean));
  const matchingRecord = evidence.find(record => drugs.has(normalizedDrug(record.drug))
    && !isLinkOnlyLiteratureItem(record) && record.quote.trim() && safeMedicalSourceUrl(record.url));
  const matchingUrl = safeMedicalSourceUrl(matchingRecord?.url);

  if (!referenceUrl && !(matchingRecord && matchingUrl)) return null;

  return (
    <div className="eq-source-links">
      {reference && referenceUrl && (
        <a className="eq-source-link" href={referenceUrl} target="_blank" rel="noopener noreferrer">
          {reference.label}<span className="eq-external-mark" aria-hidden="true">↗</span>
        </a>
      )}
      {matchingRecord && matchingUrl && (
        <a className="eq-source-link" href={matchingUrl} target="_blank" rel="noopener noreferrer">
          관련 문헌 · {matchingRecord.sourceLabel.replace(/\s*↗$/, '').trim()}<span className="eq-external-mark" aria-hidden="true">↗</span>
        </a>
      )}
    </div>
  );
}
