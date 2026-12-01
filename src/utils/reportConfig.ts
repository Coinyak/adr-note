import type { EvaluationProfile, PolicyMode, ReportConfig } from '../types/adr';

export const POLICY_MODE_LABELS: Record<PolicyMode, string> = {
  clinical: '표준 보고',
  strict: '엄격 규제',
};

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as UnknownRecord : null;
}

function normalizedPolicy(value: unknown): PolicyMode {
  return value === 'strict' ? 'strict' : 'clinical';
}

function normalizeEvaluationProfiles(value: unknown, fallback: ReportConfig): EvaluationProfile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index) => {
    const raw = asRecord(item);
    const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
    if (!raw || !name) return [];
    const legacyAcademic = raw.policy === 'academic';
    const evalTools = asRecord(raw.evalTools);
    const opinionParts = asRecord(raw.opinionParts);
    return [{
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : `evaluation_profile_${index}`,
      name,
      policy: legacyAcademic ? 'clinical' : normalizedPolicy(raw.policy),
      evalTools: {
        who: typeof evalTools?.who === 'boolean' ? evalTools.who : fallback.evalTools.who,
        kor: typeof evalTools?.kor === 'boolean' ? evalTools.kor : fallback.evalTools.kor,
        naranjo: typeof evalTools?.naranjo === 'boolean' ? evalTools.naranjo : fallback.evalTools.naranjo,
        ctcae: typeof evalTools?.ctcae === 'boolean' ? evalTools.ctcae : fallback.evalTools.ctcae,
      },
      opinionParts: {
        clinical: typeof opinionParts?.clinical === 'boolean' ? opinionParts.clinical : fallback.opinionParts.clinical,
        concomDiff: legacyAcademic || (typeof opinionParts?.concomDiff === 'boolean' ? opinionParts.concomDiff : fallback.opinionParts.concomDiff),
        literature: typeof opinionParts?.literature === 'boolean' ? opinionParts.literature : fallback.opinionParts.literature,
        causality: typeof opinionParts?.causality === 'boolean' ? opinionParts.causality : fallback.opinionParts.causality,
        severity: typeof opinionParts?.severity === 'boolean' ? opinionParts.severity : fallback.opinionParts.severity,
        rechallenge: typeof opinionParts?.rechallenge === 'boolean' ? opinionParts.rechallenge : fallback.opinionParts.rechallenge,
      },
      ending: raw.ending === 'polite' ? 'polite' : fallback.ending,
    }];
  });
}

export function normalizeReportConfig(value: unknown, fallback: ReportConfig): ReportConfig {
  const raw = asRecord(value);
  const sections = asRecord(raw?.sections);
  const evalTools = asRecord(raw?.evalTools);
  const opinionParts = asRecord(raw?.opinionParts);
  const customRules = Array.isArray(raw?.customRules)
    ? raw.customRules.flatMap((item) => {
        const rule = asRecord(item);
        if (!rule || typeof rule.id !== 'string' || typeof rule.text !== 'string') return [];
        return [{ id: rule.id, text: rule.text, enabled: rule.enabled !== false }];
      })
    : fallback.customRules;

  return {
    sections: {
      patient: typeof sections?.patient === 'boolean' ? sections.patient : fallback.sections.patient,
      adr: typeof sections?.adr === 'boolean' ? sections.adr : fallback.sections.adr,
      detail: typeof sections?.detail === 'boolean' ? sections.detail : fallback.sections.detail,
      opinion: typeof sections?.opinion === 'boolean' ? sections.opinion : fallback.sections.opinion,
      suspect: typeof sections?.suspect === 'boolean' ? sections.suspect : fallback.sections.suspect,
      concom: typeof sections?.concom === 'boolean' ? sections.concom : fallback.sections.concom,
      refs: typeof sections?.refs === 'boolean' ? sections.refs : fallback.sections.refs,
    },
    showRegNo: typeof raw?.showRegNo === 'boolean' ? raw.showRegNo : fallback.showRegNo,
    detailStyle: raw?.detailStyle === 'prose' ? 'prose' : fallback.detailStyle,
    evalTools: {
      who: typeof evalTools?.who === 'boolean' ? evalTools.who : fallback.evalTools.who,
      kor: typeof evalTools?.kor === 'boolean' ? evalTools.kor : fallback.evalTools.kor,
      naranjo: typeof evalTools?.naranjo === 'boolean' ? evalTools.naranjo : fallback.evalTools.naranjo,
      ctcae: typeof evalTools?.ctcae === 'boolean' ? evalTools.ctcae : fallback.evalTools.ctcae,
    },
    opinionParts: {
      clinical: typeof opinionParts?.clinical === 'boolean' ? opinionParts.clinical : fallback.opinionParts.clinical,
      concomDiff: typeof opinionParts?.concomDiff === 'boolean' ? opinionParts.concomDiff : fallback.opinionParts.concomDiff,
      literature: typeof opinionParts?.literature === 'boolean' ? opinionParts.literature : fallback.opinionParts.literature,
      causality: typeof opinionParts?.causality === 'boolean' ? opinionParts.causality : fallback.opinionParts.causality,
      severity: typeof opinionParts?.severity === 'boolean' ? opinionParts.severity : fallback.opinionParts.severity,
      rechallenge: typeof opinionParts?.rechallenge === 'boolean' ? opinionParts.rechallenge : fallback.opinionParts.rechallenge,
    },
    ending: raw?.ending === 'polite' ? 'polite' : fallback.ending,
    customRules,
    evaluationProfiles: normalizeEvaluationProfiles(raw?.evaluationProfiles, fallback),
  };
}

export function normalizeStoredEvaluationSettings(
  policyValue: unknown,
  configValue: unknown,
  fallback: ReportConfig,
): { policy: PolicyMode; reportConfig: ReportConfig; migratedLegacyAcademic: boolean } {
  const migratedPolicyAcademic = policyValue === 'academic';
  const storedConfig = asRecord(configValue);
  const migratedProfileAcademic = Array.isArray(storedConfig?.evaluationProfiles)
    && storedConfig.evaluationProfiles.some((profile) => asRecord(profile)?.policy === 'academic');
  const migratedLegacyAcademic = migratedPolicyAcademic || migratedProfileAcademic;
  const reportConfig = normalizeReportConfig(configValue, fallback);
  if (migratedPolicyAcademic) {
    reportConfig.opinionParts = { ...reportConfig.opinionParts, concomDiff: true };
  }
  return {
    policy: migratedPolicyAcademic ? 'clinical' : normalizedPolicy(policyValue),
    reportConfig,
    migratedLegacyAcademic,
  };
}
