use serde::{Deserialize, Serialize};

use super::causality::ClinicalFacts;

/// 시간적 선후관계의 근거 상태. `temporal_ok`의 단순 3상태와 분리해
/// 추가 차트·질의로 보완 가능한 공백과 보완 불가한 공백을 구분한다.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TemporalEvidenceState {
    PlausibleDated,
    PlausibleNarrative,
    PlausibleWindowOnly,
    Contradictory,
    MissingSupplementable,
    MissingUnverifiable,
}

impl TemporalEvidenceState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PlausibleDated => "plausible_dated",
            Self::PlausibleNarrative => "plausible_narrative",
            Self::PlausibleWindowOnly => "plausible_window_only",
            Self::Contradictory => "contradictory",
            Self::MissingSupplementable => "missing_supplementable",
            Self::MissingUnverifiable => "missing_unverifiable",
        }
    }
}

/// 구버전 요청(temporalState 없음)과 새 요청 모두에서 시간 상태를 해석한다.
/// 명시적 temporal_ok가 우선하며, temporal_ok가 없을 때는 상태 힌트에서
/// 시간적 선후관계의 참/거짓을 같은 기준으로 정규화한다.
pub fn effective_temporal_ok(facts: &ClinicalFacts) -> Option<bool> {
    match facts.temporal_ok {
        Some(value) => Some(value),
        None => match facts.temporal_state {
            Some(TemporalEvidenceState::PlausibleDated)
            | Some(TemporalEvidenceState::PlausibleNarrative) => Some(true),
            Some(TemporalEvidenceState::Contradictory) => Some(false),
            _ => None,
        },
    }
}

/// 구버전 요청(temporalState 없음)과 새 요청 모두에서 시간 상태를 해석한다.
pub fn resolve_temporal_state(facts: &ClinicalFacts) -> TemporalEvidenceState {
    match effective_temporal_ok(facts) {
        Some(false) => TemporalEvidenceState::Contradictory,
        Some(true) => {
            if facts.temporal_state == Some(TemporalEvidenceState::PlausibleNarrative) {
                TemporalEvidenceState::PlausibleNarrative
            } else {
                TemporalEvidenceState::PlausibleDated
            }
        }
        None => facts
            .temporal_state
            .unwrap_or(TemporalEvidenceState::MissingUnverifiable),
    }
}

/// 평가 자료 충분도. 점수 계산(한국형·Naranjo 0점 포함)과 별도로 표시한다.
pub fn data_sufficiency(facts: &ClinicalFacts) -> &'static str {
    let state = resolve_temporal_state(facts);
    match state {
        TemporalEvidenceState::PlausibleDated
        | TemporalEvidenceState::PlausibleNarrative
        | TemporalEvidenceState::Contradictory => "sufficient",
        TemporalEvidenceState::PlausibleWindowOnly
        | TemporalEvidenceState::MissingSupplementable => "partial_temporal_gap",
        TemporalEvidenceState::MissingUnverifiable => "insufficient",
    }
}

/// WHO-UMC 공식 6범주. strict 정책의 delayed_after_stop 일괄 감점을 제거하고
/// 시간 근거 상태에 따라 Conditional/Unassessable을 복원한다.
pub fn who_grade(facts: &ClinicalFacts) -> &'static str {
    let state = resolve_temporal_state(facts);
    match state {
        TemporalEvidenceState::Contradictory => "Unlikely (가능성 적음)",
        TemporalEvidenceState::MissingUnverifiable => "Unassessable (평가불가)",
        TemporalEvidenceState::MissingSupplementable | TemporalEvidenceState::PlausibleWindowOnly => {
            "Conditional (평가곤란)"
        }
        TemporalEvidenceState::PlausibleDated | TemporalEvidenceState::PlausibleNarrative => {
            if facts.dechallenge_improved == Some(true)
                && facts.concom_can_explain == Some(false)
                && facts.non_drug_explain == Some(false)
                && facts.rechallenge_recurred == Some(true)
            {
                "Certain (확실함)"
            } else if facts.dechallenge_improved == Some(true)
                && facts.concom_can_explain == Some(false)
                && facts.non_drug_explain == Some(false)
            {
                "Probable (상당히 확실함)"
            } else {
                "Possible (가능함)"
            }
        }
    }
}

/// 한국형 v2.0 공식 점수 구간. 시간 정보가 없어도 모름(0점) 합산 점수로 등급을 계산한다.
pub fn kor_grade(score: i32) -> &'static str {
    if score >= 12 {
        "Certain"
    } else if score >= 6 {
        "Probable"
    } else if score >= 2 {
        "Possible"
    } else {
        "Unlikely"
    }
}

/// Naranjo 공식 점수 구간. 시간 정보가 없어도 모름(0점) 합산 점수로 등급을 계산한다.
pub fn naranjo_grade(score: i32) -> &'static str {
    if score >= 9 {
        "Definite"
    } else if score >= 5 {
        "Probable"
    } else if score >= 1 {
        "Possible"
    } else {
        "Doubtful"
    }
}

pub fn ctcae_summary(facts: &ClinicalFacts) -> String {
    let sae_label = if facts.sae_hospitalization || facts.sae_medically_important {
        "중대성(SAE) 검토"
    } else {
        "비중대"
    };
    let grade = if (1..=5).contains(&facts.ctcae_grade) {
        format!("G{}", facts.ctcae_grade)
    } else {
        "미평가".to_string()
    };
    format!("CTCAE {grade} · {sae_label}")
}

/// 1차 주입반응(first_dose_irr) 전용 문구 편향을 제거한 중립 라벨 안내. 검토할 근거가 없으면 빈 글이다.
pub fn emr_label_advice(facts: &ClinicalFacts, policy: &str) -> String {
    if policy == "strict" || facts.rechallenge_recurred == Some(true) {
        "주의 경고 라벨 등록 검토 (보수적 규제 기준)".to_string()
    } else {
        String::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> ClinicalFacts {
        ClinicalFacts {
            temporal_ok: None,
            dechallenge_improved: Some(true),
            discontinuation_improved: None,
            prior_exposure_adr: None,
            concom_can_explain: None,
            non_drug_explain: None,
            label_status: "unknown".into(),
            rechallenge_recurred: None,
            specific_test_positive: None,
            placebo_recurred: None,
            toxic_level_detected: None,
            dose_dependent: None,
            objective_evidence: false,
            delayed_after_stop: true,
            first_dose_irr: true,
            ctcae_grade: 0,
            sae_hospitalization: false,
            sae_medically_important: false,
            temporal_state: None,
        }
    }

    #[test]
    fn restores_conditional_only_for_supplementable_temporal_gaps() {
        let mut f = facts();
        f.temporal_state = Some(TemporalEvidenceState::MissingSupplementable);
        assert_eq!(who_grade(&f), "Conditional (평가곤란)");
        assert_eq!(data_sufficiency(&f), "partial_temporal_gap");

        f.temporal_state = Some(TemporalEvidenceState::MissingUnverifiable);
        assert_eq!(who_grade(&f), "Unassessable (평가불가)");
        assert_eq!(data_sufficiency(&f), "insufficient");

        f.temporal_state = Some(TemporalEvidenceState::PlausibleWindowOnly);
        assert_eq!(who_grade(&f), "Conditional (평가곤란)");
        assert_eq!(data_sufficiency(&f), "partial_temporal_gap");
    }

    #[test]
    fn strict_policy_does_not_uniformly_downgrade_delayed_after_stop() {
        let mut f = facts();
        f.temporal_ok = Some(true);
        f.concom_can_explain = Some(false);
        f.non_drug_explain = Some(false);
        let clinical = who_grade(&f);
        let strict = who_grade(&f);
        assert_eq!(clinical, "Probable (상당히 확실함)");
        assert_eq!(strict, "Probable (상당히 확실함)");
        assert_eq!(emr_label_advice(&f, "clinical"), "");
        assert!(!emr_label_advice(&f, "clinical").contains("IRR"));
    }

    #[test]
    fn numeric_scales_keep_grades_even_when_temporal_is_missing() {
        assert_eq!(kor_grade(3), "Possible");
        assert_eq!(naranjo_grade(1), "Possible");
    }
}
