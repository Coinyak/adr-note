use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClinicalFacts {
    pub temporal_ok: Option<bool>,
    pub dechallenge_improved: Option<bool>,
    pub prior_exposure_adr: Option<bool>,
    pub concom_can_explain: Option<bool>,
    pub non_drug_explain: Option<bool>,
    pub label_status: String,
    pub rechallenge_recurred: Option<bool>,
    pub specific_test_positive: Option<bool>,
    pub placebo_recurred: Option<bool>,
    pub toxic_level_detected: Option<bool>,
    pub dose_dependent: Option<bool>,
    pub objective_evidence: bool,
    pub delayed_after_stop: bool,
    pub first_dose_irr: bool,
    pub ctcae_grade: u8,
    pub sae_hospitalization: bool,
    pub sae_medically_important: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CausalityItem {
    pub label: String,
    pub state: String,
    pub score: i32,
    pub note: String,
    pub locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CausalityEvaluation {
    pub policy: String,
    pub who_grade: String,
    pub kor_score: i32,
    pub kor_grade: String,
    pub kor_items: Vec<CausalityItem>,
    pub naranjo_score: i32,
    pub naranjo_grade: String,
    pub naranjo_items: Vec<CausalityItem>,
    pub ctcae_summary: String,
    pub emr_label_advice: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExistingLockedItems {
    #[serde(default)]
    pub kor_items: Vec<CausalityItem>,
    #[serde(default)]
    pub naranjo_items: Vec<CausalityItem>,
}

fn build_item(label: &str, state: &str, score: i32, note: &str) -> CausalityItem {
    CausalityItem {
        label: label.to_string(),
        state: state.to_string(),
        score,
        note: note.to_string(),
        locked: false,
    }
}

fn merge_locked(generated: Vec<CausalityItem>, prev: Option<&Vec<CausalityItem>>) -> Vec<CausalityItem> {
    let Some(old_items) = prev else {
        return generated;
    };
    generated
        .into_iter()
        .map(|item| {
            let prefix = item
                .label
                .split('.')
                .next()
                .map(|p| format!("{p}."))
                .unwrap_or_else(|| item.label.clone());
            if let Some(locked_match) = old_items
                .iter()
                .find(|o| o.locked && (o.label == item.label || o.label.starts_with(&prefix)))
            {
                locked_match.clone()
            } else {
                item
            }
        })
        .collect()
}

pub fn evaluate_causality(
    facts: &ClinicalFacts,
    policy: &str,
    existing_locked: Option<&ExistingLockedItems>,
) -> CausalityEvaluation {
    let (t_s, t_st, t_n) = match facts.temporal_ok {
        Some(true) => (3, "ok", "투약 후 시간적 선후관계 타당 (+3)"),
        Some(false) => (-3, "no", "투약 전 발현 등 선후관계 모순 (-3)"),
        None => (0, "na", "선후관계 정보 없음 (0)"),
    };
    let (d_s, d_st, d_n) = match facts.dechallenge_improved {
        Some(true) => (3, "ok", "감량 또는 투약 중단 후 임상적 호전 (+3)"),
        Some(false) => (-2, "no", "감량/중단과 무관한 경과 (-2)"),
        None => (0, "na", "감량·중단 미시행 또는 정보 없음 (0)"),
    };
    let (p_s, p_st, p_n) = match facts.prior_exposure_adr {
        Some(true) => (1, "ok", "동일/유사 약물 과거 이상사례 경험 (+1)"),
        Some(false) => (-1, "no", "동일/유사 약물 과거 이상사례 없음 (-1)"),
        None => (0, "na", "과거력 정보 없음 (0)"),
    };
    let (c_s, c_st, c_n) = match facts.concom_can_explain {
        Some(false) => (2, "ok", "병용약물 단독으로 설명 불가 (+2)"),
        Some(true) => (-3, "no", "병용약물 단독으로 설명 가능 (-3)"),
        None => (0, "na", "병용약 설명 정보 부족/불명확 (0)"),
    };
    let (nd_s, nd_st, nd_n) = match facts.non_drug_explain {
        Some(false) => (1, "ok", "비약물요인(기저질환 등)으로 설명 불가 (+1)"),
        Some(true) => (-1, "no", "비약물요인으로 설명 가능 (-1)"),
        None => (0, "na", "비약물요인 정보 없음 (0)"),
    };
    let (l_s, l_st, l_n) = match facts.label_status.as_str() {
        "labeled" => (3, "ok", "허가사항(라벨/KPIC)에 반영됨 (+3)"),
        "case_report" => (2, "ok", "허가사항 미반영이나 증례보고 존재 (+2)"),
        _ => (0, "na", "알려진 바 없음 (0)"),
    };
    let (r_s, r_st, r_n) = match facts.rechallenge_recurred {
        Some(true) => (3, "ok", "재투여 시 동일 이상사례 재발 (+3)"),
        Some(false) => (-2, "no", "재투여 시 재발하지 않음 (-2)"),
        None => (0, "na", "재투여 미시행 또는 정보 없음 (0)"),
    };
    let (sp_s, sp_st, sp_n) = match facts.specific_test_positive {
        Some(true) => (3, "ok", "특이 검사(유발/혈중농도) 양성 (+3)"),
        Some(false) => (-1, "no", "특이 검사 음성 (-1)"),
        None => (0, "na", "특이 검사 미시행 또는 결과 모름 (0)"),
    };

    let kor_generated = vec![
        build_item("1. 시간적 선후관계", t_st, t_s, t_n),
        build_item("2. 감량 또는 중단", d_st, d_s, d_n),
        build_item("3. 이상사례 과거력", p_st, p_s, p_n),
        build_item("4. 병용약물", c_st, c_s, c_n),
        build_item("5. 비약물요인", nd_st, nd_s, nd_n),
        build_item("6. 약물에 대해 알려진 정보", l_st, l_s, l_n),
        build_item("7. 재투약", r_st, r_s, r_n),
        build_item("8. 특이적인 검사", sp_st, sp_s, sp_n),
    ];
    // 시간적 선후관계가 없으면 WHO-UMC는 Unassessable이므로 한국형·Naranjo 수치 점수도 남기지 않는다.
    // 중단 후 호전만 확인된 경우에도 세 척도를 같은 정책(평가불가)으로 맞춘다.
    let insufficient_info = facts.temporal_ok.is_none();
    let kor_items = merge_locked(kor_generated, existing_locked.map(|e| &e.kor_items));
    let kor_score: i32 = kor_items.iter().map(|i| i.score).sum();
    let kor_grade = if insufficient_info {
        "Unassessable"
    } else if kor_score >= 12 {
        "Certain"
    } else if kor_score >= 6 {
        "Probable"
    } else if kor_score >= 2 {
        "Possible"
    } else {
        "Unlikely"
    }
    .to_string();

    let (nq1, nq1s, nq1n) = if facts.label_status == "labeled" || facts.label_status == "case_report" {
        (1, "ok", "기존 보고 존재 (+1)")
    } else {
        (0, "na", "모름/없음 (0)")
    };
    let (nq2, nq2s, nq2n) = match facts.temporal_ok {
        Some(true) => (2, "ok", "투여 후 이상사례 발생 (+2)"),
        Some(false) => (-1, "no", "투여 전 발생 (-1)"),
        None => (0, "na", "모름 (0)"),
    };
    let (nq3, nq3s, nq3n) = match facts.dechallenge_improved {
        Some(true) => (1, "ok", "중단/길항제 후 호전 (+1)"),
        _ => (0, "na", "아니오 또는 모름 (0)"),
    };
    let (nq4, nq4s, nq4n) = match facts.rechallenge_recurred {
        Some(true) => (2, "ok", "재투여 시 재발 (+2)"),
        Some(false) => (-1, "no", "재투여 시 비재발 (-1)"),
        None => (0, "na", "재투여 정보 없음 (0)"),
    };
    let (nq5, nq5s, nq5n) = match (facts.concom_can_explain, facts.non_drug_explain) {
        (Some(false), Some(false)) => (2, "ok", "대체 원인 없음 (+2)"),
        (Some(true), _) | (_, Some(true)) => (-1, "no", "대체 원인 존재 (-1)"),
        _ => (0, "na", "대체 원인 배제 불완전 (0)"),
    };
    let (nq6, nq6s, nq6n) = match facts.placebo_recurred {
        Some(true) => (-1, "no", "위약 재발 (-1)"),
        Some(false) => (1, "ok", "위약 비재발 (+1)"),
        None => (0, "na", "미시행 (0)"),
    };
    let (nq7, nq7s, nq7n) = match facts.toxic_level_detected {
        Some(true) => (1, "ok", "독성 농도 검출 (+1)"),
        _ => (0, "na", "미시행/해당없음 (0)"),
    };
    let (nq8, nq8s, nq8n) = match facts.dose_dependent {
        Some(true) => (1, "ok", "용량/속도 비례 변화 (+1)"),
        _ => (0, "na", "아니오/모름 (0)"),
    };
    let (nq9, nq9s, nq9n) = match facts.prior_exposure_adr {
        Some(true) => (1, "ok", "과거 유사 약물 반응 (+1)"),
        _ => (0, "na", "없음/모름 (0)"),
    };
    let (nq10, nq10s, nq10n) = if facts.objective_evidence {
        (1, "ok", "객관적 증거 확인 (+1)")
    } else {
        (0, "na", "객관적 증거 미확인 (0)")
    };

    let naranjo_generated = vec![
        build_item("1. 기존 보고 여부", nq1s, nq1, nq1n),
        build_item("2. 의심약 투여 후 발생", nq2s, nq2, nq2n),
        build_item("3. 중단/길항제 후 호전", nq3s, nq3, nq3n),
        build_item("4. 재투여 시 재발", nq4s, nq4, nq4n),
        build_item("5. 대체 원인 존재 여부", nq5s, nq5, nq5n),
        build_item("6. 위약 투여 시 재발", nq6s, nq6, nq6n),
        build_item("7. 혈중 독성 농도", nq7s, nq7, nq7n),
        build_item("8. 용량/속도 반응", nq8s, nq8, nq8n),
        build_item("9. 과거 유사 반응", nq9s, nq9, nq9n),
        build_item("10. 객관적 증거", nq10s, nq10, nq10n),
    ];
    let naranjo_items = merge_locked(naranjo_generated, existing_locked.map(|e| &e.naranjo_items));
    let naranjo_score: i32 = naranjo_items.iter().map(|i| i.score).sum();
    let naranjo_grade = if insufficient_info {
        "Unassessable"
    } else if naranjo_score >= 9 {
        "Definite"
    } else if naranjo_score >= 5 {
        "Probable"
    } else if naranjo_score >= 1 {
        "Possible"
    } else {
        "Doubtful"
    }
    .to_string();

    let is_strict = policy == "strict";
    let who_grade = if facts.temporal_ok == Some(false) {
        "Unlikely (가능성 적음)"
    } else if facts.temporal_ok == Some(true)
        && facts.dechallenge_improved == Some(true)
        && facts.concom_can_explain == Some(false)
        && facts.non_drug_explain == Some(false)
        && facts.rechallenge_recurred == Some(true)
    {
        "Certain (확실함)"
    } else if facts.temporal_ok == Some(true)
        && facts.dechallenge_improved == Some(true)
        && !(is_strict && facts.delayed_after_stop)
        && facts.concom_can_explain == Some(false)
        && facts.non_drug_explain == Some(false)
    {
        "Probable (상당히 확실함)"
    } else if facts.temporal_ok == Some(true) {
        "Possible (가능함)"
    } else {
        "Unassessable (평가불가)"
    }
    .to_string();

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
    let ctcae_summary = format!("CTCAE {grade} · {sae_label}");

    let emr_label_advice = if is_strict || (!facts.first_dose_irr && facts.rechallenge_recurred == Some(true)) {
        "주의 경고 라벨 등록 검토 (보수적 규제 기준)".to_string()
    } else if facts.first_dose_irr && facts.rechallenge_recurred != Some(true) {
        "영구 금기 등록 지양 → \"1차 주입 특이 IRR (전처치 하 재투여 가능)\" 기록".to_string()
    } else {
        "임상 경과 및 재투여 여부에 따라 알레르기 라벨 판단".to_string()
    };

    CausalityEvaluation {
        policy: policy.to_string(),
        who_grade,
        kor_score,
        kor_grade,
        kor_items,
        naranjo_score,
        naranjo_grade,
        naranjo_items,
        ctcae_summary,
        emr_label_advice,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_irr_facts() -> ClinicalFacts {
        ClinicalFacts {
            temporal_ok: Some(true),
            dechallenge_improved: Some(true),
            prior_exposure_adr: Some(false),
            concom_can_explain: Some(false),
            non_drug_explain: Some(false),
            label_status: "labeled".into(),
            rechallenge_recurred: None,
            specific_test_positive: None,
            placebo_recurred: None,
            toxic_level_detected: None,
            dose_dependent: Some(true),
            objective_evidence: true,
            delayed_after_stop: true,
            first_dose_irr: true,
            ctcae_grade: 3,
            sae_hospitalization: false,
            sae_medically_important: true,
        }
    }

    #[test]
    fn unknown_ctcae_grade_is_not_inferred_from_seriousness() {
        let mut facts = sample_irr_facts();
        facts.ctcae_grade = 0;
        let eval = evaluate_causality(&facts, "clinical", None);
        assert_eq!(eval.ctcae_summary, "CTCAE 미평가 · 중대성(SAE) 검토");
    }

    #[test]
    fn korean_v2_scores_exact_weights_and_probable_band() {
        let eval = evaluate_causality(&sample_irr_facts(), "clinical", None);
        assert_eq!(eval.kor_score, 11);
        assert_eq!(eval.kor_grade, "Probable");
        assert_eq!(eval.who_grade, "Probable (상당히 확실함)");
    }

    #[test]
    fn strict_policy_downgrades_delayed_stop_with_concom_uncertainty() {
        let mut facts = sample_irr_facts();
        facts.concom_can_explain = None;
        let eval = evaluate_causality(&facts, "strict", None);
        assert_eq!(eval.who_grade, "Possible (가능함)");
        assert!(eval.emr_label_advice.contains("주의"));
    }

    #[test]
    fn manual_locked_items_are_preserved_during_reevaluation() {
        let prev = ExistingLockedItems {
            kor_items: vec![CausalityItem {
                label: "1. 시간적 선후관계".into(),
                state: "no".into(),
                score: -3,
                note: "사용자 직접 수정 메모".into(),
                locked: true,
            }],
            naranjo_items: vec![],
        };
        let eval = evaluate_causality(&sample_irr_facts(), "clinical", Some(&prev));
        assert_eq!(eval.kor_items[0].note, "사용자 직접 수정 메모");
        assert_eq!(eval.kor_items[0].score, -3);
        assert_eq!(eval.kor_score, 5);
    }

    #[test]
    fn non_drug_explanation_downgrades_probable_to_possible() {
        let mut facts = sample_irr_facts();
        facts.non_drug_explain = Some(true);
        let eval = evaluate_causality(&facts, "clinical", None);
        assert_eq!(eval.who_grade, "Possible (가능함)");
    }

    #[test]
    fn locking_naranjo_item_10_does_not_overwrite_item_1() {
        let eval_base = evaluate_causality(&sample_irr_facts(), "clinical", None);
        let mut prev = ExistingLockedItems {
            kor_items: eval_base.kor_items.clone(),
            naranjo_items: eval_base.naranjo_items.clone(),
        };
        prev.naranjo_items[9].locked = true;
        prev.naranjo_items[9].note = "객관적 증거 10번 잠금".into();
        let eval_after = evaluate_causality(&sample_irr_facts(), "clinical", Some(&prev));
        assert_eq!(eval_after.naranjo_items[0].label, "1. 기존 보고 여부");
        assert!(!eval_after.naranjo_items[0].locked);
        assert_eq!(eval_after.naranjo_items[9].label, "10. 객관적 증거");
        assert_eq!(eval_after.naranjo_items[9].note, "객관적 증거 10번 잠금");
    }

    #[test]
    fn dechallenge_separates_improved_not_improved_and_unknown() {
        let mut base = sample_irr_facts();
        base.delayed_after_stop = false;

        let improved = evaluate_causality(&base, "clinical", None);
        assert_eq!(improved.kor_items[1].score, 3);
        assert_eq!(improved.kor_items[1].state, "ok");
        assert_eq!(improved.who_grade, "Probable (상당히 확실함)");

        let mut not_improved = base.clone();
        not_improved.dechallenge_improved = Some(false);
        let eval_no = evaluate_causality(&not_improved, "clinical", None);
        assert_eq!(eval_no.kor_items[1].score, -2);
        assert_eq!(eval_no.kor_items[1].state, "no");
        assert_eq!(eval_no.who_grade, "Possible (가능함)");

        let mut unknown = base;
        unknown.dechallenge_improved = None;
        let eval_unknown = evaluate_causality(&unknown, "clinical", None);
        assert_eq!(eval_unknown.kor_items[1].score, 0);
        assert_eq!(eval_unknown.kor_items[1].state, "na");
        assert_eq!(eval_unknown.who_grade, "Possible (가능함)");
    }

    #[test]
    fn who_probable_requires_alternative_causes_explicitly_excluded() {
        let mut base = sample_irr_facts();
        base.delayed_after_stop = false;

        assert_eq!(
            evaluate_causality(&base, "clinical", None).who_grade,
            "Probable (상당히 확실함)"
        );

        let mut concom_unknown = base.clone();
        concom_unknown.concom_can_explain = None;
        assert_eq!(
            evaluate_causality(&concom_unknown, "clinical", None).who_grade,
            "Possible (가능함)"
        );

        let mut non_drug_unknown = base;
        non_drug_unknown.non_drug_explain = None;
        assert_eq!(
            evaluate_causality(&non_drug_unknown, "clinical", None).who_grade,
            "Possible (가능함)"
        );
    }

    #[test]
    fn strict_policy_downgrades_delayed_stop_even_when_alternatives_excluded() {
        let facts = sample_irr_facts();
        assert_eq!(
            evaluate_causality(&facts, "clinical", None).who_grade,
            "Probable (상당히 확실함)"
        );
        let strict_eval = evaluate_causality(&facts, "strict", None);
        assert_eq!(strict_eval.who_grade, "Possible (가능함)");
        assert!(strict_eval.emr_label_advice.contains("주의"));
    }

    #[test]
    fn out_of_range_ctcae_grade_falls_back_to_unassessed() {
        for invalid_grade in [6, 99] {
            let mut facts = sample_irr_facts();
            facts.ctcae_grade = invalid_grade;
            let eval = evaluate_causality(&facts, "clinical", None);
            assert_eq!(eval.ctcae_summary, "CTCAE 미평가 · 중대성(SAE) 검토");
        }
    }

    #[test]
    fn missing_temporal_relation_is_unassessable_for_all_scales_even_with_dechallenge() {
        let mut facts = sample_irr_facts();
        facts.temporal_ok = None;
        facts.dechallenge_improved = Some(true);
        let eval = evaluate_causality(&facts, "clinical", None);
        assert_eq!(eval.who_grade, "Unassessable (평가불가)");
        assert_eq!(eval.kor_grade, "Unassessable");
        assert_eq!(eval.naranjo_grade, "Unassessable");
        // 문항 점수 합은 유지하지만 등급은 수치 등급으로 남기지 않는다.
        assert_eq!(eval.kor_score, eval.kor_items.iter().map(|i| i.score).sum::<i32>());
        assert_eq!(eval.naranjo_score, eval.naranjo_items.iter().map(|i| i.score).sum::<i32>());
    }

    #[test]
    fn insufficient_info_returns_unassessable_instead_of_numeric_grade() {
        let mut facts = sample_irr_facts();
        facts.temporal_ok = None;
        facts.dechallenge_improved = None;
        let eval = evaluate_causality(&facts, "clinical", None);
        assert_eq!(eval.who_grade, "Unassessable (평가불가)");
        assert_eq!(eval.kor_grade, "Unassessable");
        assert_eq!(eval.naranjo_grade, "Unassessable");

        facts.temporal_ok = Some(false);
        facts.dechallenge_improved = Some(false);
        let negative_eval = evaluate_causality(&facts, "clinical", None);
        assert_eq!(negative_eval.who_grade, "Unlikely (가능성 적음)");
        assert_ne!(negative_eval.kor_grade, "Unassessable");
        assert_ne!(negative_eval.naranjo_grade, "Unassessable");
    }

    #[test]
    fn locked_unrelated_item_keeps_unassessable_when_temporal_missing() {
        let mut facts = sample_irr_facts();
        facts.temporal_ok = None;
        facts.dechallenge_improved = Some(true);
        let baseline = evaluate_causality(&facts, "clinical", None);
        let mut kor_locked = baseline.kor_items.clone();
        if let Some(last) = kor_locked.last_mut() {
            last.locked = true;
        }
        let mut nar_locked = baseline.naranjo_items.clone();
        if let Some(first) = nar_locked.first_mut() {
            first.locked = true;
        }
        let eval = evaluate_causality(
            &facts,
            "clinical",
            Some(&ExistingLockedItems {
                kor_items: kor_locked,
                naranjo_items: nar_locked,
            }),
        );
        assert_eq!(eval.who_grade, "Unassessable (평가불가)");
        assert_eq!(eval.kor_grade, "Unassessable");
        assert_eq!(eval.naranjo_grade, "Unassessable");
    }
}
