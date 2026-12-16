use adr_note_lib::clinical::causality::{evaluate_causality, ClinicalFacts};
use adr_note_lib::clinical::causality_temporal::{
    data_sufficiency, effective_concom_can_explain, effective_temporal_ok, kor_grade,
    naranjo_grade, resolve_temporal_state, who_grade, InteractionContribution,
    TemporalEvidenceState,
};
use serde::Deserialize;

fn base_facts() -> ClinicalFacts {
    ClinicalFacts {
        temporal_ok: None,
        temporal_state: None,
        dechallenge_improved: None,
        prior_exposure_adr: None,
        concom_can_explain: None,
        interaction_contribution: InteractionContribution::None,
        non_drug_explain: None,
        label_status: "unknown".into(),
        rechallenge_recurred: None,
        specific_test_positive: None,
        placebo_recurred: None,
        toxic_level_detected: None,
        dose_dependent: None,
        objective_evidence: false,
        delayed_after_stop: false,
        first_dose_irr: false,
        ctcae_grade: 0,
        sae_hospitalization: false,
        sae_medically_important: false,
    }
}

fn expected_state(facts: &ClinicalFacts) -> TemporalEvidenceState {
    match facts.temporal_ok {
        Some(false) => TemporalEvidenceState::Contradictory,
        Some(true) => {
            if facts.temporal_state == Some(TemporalEvidenceState::PlausibleNarrative) {
                TemporalEvidenceState::PlausibleNarrative
            } else {
                TemporalEvidenceState::PlausibleDated
            }
        }
        None => match facts.temporal_state {
            Some(TemporalEvidenceState::PlausibleDated) => TemporalEvidenceState::PlausibleDated,
            Some(TemporalEvidenceState::PlausibleNarrative) => TemporalEvidenceState::PlausibleNarrative,
            Some(TemporalEvidenceState::Contradictory) => TemporalEvidenceState::Contradictory,
            Some(TemporalEvidenceState::PlausibleWindowOnly) => TemporalEvidenceState::PlausibleWindowOnly,
            Some(TemporalEvidenceState::MissingSupplementable) => TemporalEvidenceState::MissingSupplementable,
            _ => TemporalEvidenceState::MissingUnverifiable,
        },
    }
}

fn expected_who(
    state: TemporalEvidenceState,
    dechallenge: Option<bool>,
    concom: Option<bool>,
    non_drug: Option<bool>,
    rechallenge: Option<bool>,
) -> &'static str {
    match state {
        TemporalEvidenceState::Contradictory => "Unlikely (가능성 적음)",
        TemporalEvidenceState::MissingUnverifiable => "Unassessable (평가불가)",
        TemporalEvidenceState::MissingSupplementable | TemporalEvidenceState::PlausibleWindowOnly => {
            "Conditional (평가곤란)"
        }
        TemporalEvidenceState::PlausibleDated | TemporalEvidenceState::PlausibleNarrative => {
            if dechallenge == Some(true) && concom == Some(false) && non_drug == Some(false) {
                if rechallenge == Some(true) {
                    "Certain (확실함)"
                } else {
                    "Probable (상당히 확실함)"
                }
            } else {
                "Possible (가능함)"
            }
        }
    }
}

fn expected_sufficiency(state: TemporalEvidenceState) -> &'static str {
    match state {
        TemporalEvidenceState::PlausibleDated
        | TemporalEvidenceState::PlausibleNarrative
        | TemporalEvidenceState::Contradictory => "sufficient",
        TemporalEvidenceState::PlausibleWindowOnly
        | TemporalEvidenceState::MissingSupplementable => "partial_temporal_gap",
        TemporalEvidenceState::MissingUnverifiable => "insufficient",
    }
}

fn apply_temporal(facts: &mut ClinicalFacts, temporal: usize) {
    match temporal {
        0 => {
            facts.temporal_ok = None;
            facts.temporal_state = Some(TemporalEvidenceState::MissingSupplementable);
        }
        1 => {
            facts.temporal_ok = Some(true);
            facts.temporal_state = Some(TemporalEvidenceState::PlausibleDated);
        }
        _ => {
            facts.temporal_ok = Some(false);
            facts.temporal_state = Some(TemporalEvidenceState::Contradictory);
        }
    }
}

fn expected_effective(temporal: usize) -> Option<bool> {
    match temporal {
        0 => None,
        1 => Some(true),
        _ => Some(false),
    }
}

fn tri_state(value: usize) -> Option<bool> {
    match value {
        1 => Some(true),
        2 => Some(false),
        _ => None,
    }
}

#[test]
fn who_umc_state_space_exhaustive_5103() {
    let temporal_ok_options = [None, Some(true), Some(false)];
    let temporal_state_options = [
        None,
        Some(TemporalEvidenceState::PlausibleDated),
        Some(TemporalEvidenceState::PlausibleNarrative),
        Some(TemporalEvidenceState::PlausibleWindowOnly),
        Some(TemporalEvidenceState::Contradictory),
        Some(TemporalEvidenceState::MissingSupplementable),
        Some(TemporalEvidenceState::MissingUnverifiable),
    ];
    let tri = [None, Some(true), Some(false)];
    let mut checked = 0usize;
    for &temporal_ok in &temporal_ok_options {
        for &temporal_state in &temporal_state_options {
            for &dechallenge in &tri {
                for &concom in &tri {
                    for &non_drug in &tri {
                        for &rechallenge in &tri {
                            for interaction in [
                                InteractionContribution::None,
                                InteractionContribution::Suspected,
                                InteractionContribution::Known,
                            ] {
                            let mut facts = base_facts();
                            facts.temporal_ok = temporal_ok;
                            facts.temporal_state = temporal_state;
                            facts.dechallenge_improved = dechallenge;
                            facts.concom_can_explain = concom;
                            facts.interaction_contribution = interaction;
                            facts.non_drug_explain = non_drug;
                            facts.rechallenge_recurred = rechallenge;
                            let expected_state = expected_state(&facts);
                            let state = resolve_temporal_state(&facts);
                            assert_eq!(state, expected_state, "{facts:?}");
                            let grade = who_grade(&facts);
                            assert_eq!(
                                grade,
                                expected_who(state, dechallenge, effective_concom_can_explain(&facts), non_drug, rechallenge),
                                "{facts:?}"
                            );
                            assert_eq!(data_sufficiency(&facts), expected_sufficiency(state));
                            if grade.starts_with("Certain") {
                                assert_eq!(rechallenge, Some(true), "{facts:?}");
                            }
                            if state == TemporalEvidenceState::Contradictory {
                                assert!(grade.starts_with("Unlikely"), "{facts:?}");
                            }
                            if state == TemporalEvidenceState::MissingUnverifiable {
                                assert!(grade.starts_with("Unassessable"), "{facts:?}");
                            }
                            match effective_temporal_ok(&facts) {
                                Some(true) => assert!(matches!(
                                    state,
                                    TemporalEvidenceState::PlausibleDated
                                        | TemporalEvidenceState::PlausibleNarrative
                                )),
                                Some(false) => assert_eq!(state, TemporalEvidenceState::Contradictory),
                                None => assert!(!matches!(
                                    state,
                                    TemporalEvidenceState::PlausibleDated
                                        | TemporalEvidenceState::PlausibleNarrative
                                        | TemporalEvidenceState::Contradictory
                                )),
                            }
                            let eval = evaluate_causality(&facts, "clinical", None);
                            assert_eq!(eval.who_grade, grade);
                            assert_eq!(eval.kor_score, eval.kor_items.iter().map(|item| item.score).sum::<i32>());
                            assert_eq!(eval.naranjo_score, eval.naranjo_items.iter().map(|item| item.score).sum::<i32>());
                            // 상호작용 축 불변식: known은 배제와 동일, suspected는 감점만 중립화.
                            match interaction {
                                InteractionContribution::Known => {
                                    assert_eq!(effective_concom_can_explain(&facts), Some(false));
                                }
                                InteractionContribution::Suspected => {
                                    assert_ne!(effective_concom_can_explain(&facts), Some(true));
                                }
                                InteractionContribution::None => {
                                    assert_eq!(effective_concom_can_explain(&facts), concom);
                                }
                            }
                            checked += 1;
                            }
                        }
                    }
                }
            }
        }
    }
    assert_eq!(checked, 5_103);
}

#[test]
fn korean_v2_state_space_exhaustive_19683() {
    let labels = ["labeled", "case_report", "unknown"];
    let mut checked = 0usize;
    for temporal in 0..3 {
        for dechallenge in 0..3 {
            for prior in 0..3 {
                for concom in 0..3 {
                    for non_drug in 0..3 {
                        for label in labels {
                            for rechallenge in 0..3 {
                                for specific in 0..3 {
                                    for interaction in [
                                        InteractionContribution::None,
                                        InteractionContribution::Suspected,
                                        InteractionContribution::Known,
                                    ] {
                                    let mut facts = base_facts();
                                    facts.interaction_contribution = interaction;
                                    apply_temporal(&mut facts, temporal);
                                    facts.dechallenge_improved = tri_state(dechallenge);
                                    facts.prior_exposure_adr = tri_state(prior);
                                    facts.concom_can_explain = tri_state(concom);
                                    facts.non_drug_explain = tri_state(non_drug);
                                    facts.label_status = label.to_string();
                                    facts.rechallenge_recurred = tri_state(rechallenge);
                                    facts.specific_test_positive = tri_state(specific);
                                    let eval = evaluate_causality(&facts, "clinical", None);
                                    assert_eq!(eval.kor_items.len(), 8);
                                    assert_eq!(eval.naranjo_items.len(), 10);
                                    let kor_sum: i32 = eval.kor_items.iter().map(|item| item.score).sum();
                                    assert_eq!(eval.kor_score, kor_sum, "{facts:?}");
                                    assert_eq!(eval.kor_grade, kor_grade(eval.kor_score));
                                    let naranjo_sum: i32 = eval.naranjo_items.iter().map(|item| item.score).sum();
                                    assert_eq!(eval.naranjo_score, naranjo_sum, "{facts:?}");
                                    assert_eq!(eval.naranjo_grade, naranjo_grade(eval.naranjo_score));
                                    let effective = expected_effective(temporal);
                                    let (expected_kor, expected_kor_state) = match effective {
                                        Some(true) => (3, "ok"),
                                        Some(false) => (-3, "no"),
                                        None => (0, "na"),
                                    };
                                    assert_eq!(eval.kor_items[0].score, expected_kor, "{facts:?}");
                                    assert_eq!(eval.kor_items[0].state, expected_kor_state);
                                    let (expected_naranjo, expected_naranjo_state) = match effective {
                                        Some(true) => (2, "ok"),
                                        Some(false) => (-1, "no"),
                                        None => (0, "na"),
                                    };
                                    assert_eq!(eval.naranjo_items[1].score, expected_naranjo);
                                    assert_eq!(eval.naranjo_items[1].state, expected_naranjo_state);
                                    assert_eq!(eval.temporal_state, resolve_temporal_state(&facts).as_str());
                                    assert_eq!(eval.data_sufficiency, data_sufficiency(&facts));
                                    if eval.who_grade.starts_with("Certain") {
                                        assert_eq!(facts.rechallenge_recurred, Some(true), "{facts:?}");
                                    }
                                    let expected_kor4 = match effective_concom_can_explain(&facts) {
                                        Some(false) => 2,
                                        Some(true) => -3,
                                        None => 0,
                                    };
                                    assert_eq!(eval.kor_items[3].score, expected_kor4, "{facts:?}");
                                    checked += 1;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    assert_eq!(checked, 19_683);
}

#[test]
fn naranjo_state_space_exhaustive_39366() {
    let labels = ["labeled", "case_report", "unknown"];
    let mut checked = 0usize;
    for temporal in 0..3 {
        for dechallenge in 0..3 {
            for rechallenge in 0..3 {
                for alternative in 0..3 {
                    for placebo in 0..3 {
                        for toxic in 0..3 {
                            for dose in 0..3 {
                                for prior in 0..3 {
                                    for objective in [false, true] {
                                      for interaction in [
                                        InteractionContribution::None,
                                        InteractionContribution::Suspected,
                                        InteractionContribution::Known,
                                      ] {
                                        let mut facts = base_facts();
                                        facts.interaction_contribution = interaction;
                                        apply_temporal(&mut facts, temporal);
                                        facts.dechallenge_improved = tri_state(dechallenge);
                                        facts.rechallenge_recurred = tri_state(rechallenge);
                                        facts.placebo_recurred = tri_state(placebo);
                                        facts.toxic_level_detected = tri_state(toxic);
                                        facts.dose_dependent = tri_state(dose);
                                        facts.prior_exposure_adr = tri_state(prior);
                                        facts.objective_evidence = objective;
                                        match alternative {
                                            0 => {
                                                facts.concom_can_explain = Some(false);
                                                facts.non_drug_explain = Some(false);
                                            }
                                            1 => {
                                                facts.concom_can_explain = Some(true);
                                                facts.non_drug_explain = Some(false);
                                            }
                                            _ => {
                                                facts.concom_can_explain = None;
                                                facts.non_drug_explain = None;
                                            }
                                        }
                                        let effective = expected_effective(temporal);
                                        let expected_q2 = match effective {
                                            Some(true) => (2, "ok"),
                                            Some(false) => (-1, "no"),
                                            None => (0, "na"),
                                        };
                                        let expected_q5 = match (
                                            effective_concom_can_explain(&facts),
                                            facts.non_drug_explain,
                                        ) {
                                            (Some(false), Some(false)) => (2, "ok"),
                                            (Some(true), _) | (_, Some(true)) => (-1, "no"),
                                            _ => (0, "na"),
                                        };
                                        for label in labels {
                                            let mut per_label = facts.clone();
                                            per_label.label_status = label.to_string();
                                            let eval = evaluate_causality(&per_label, "clinical", None);
                                            assert_eq!(eval.naranjo_items.len(), 10);
                                            let sum: i32 = eval.naranjo_items.iter().map(|item| item.score).sum();
                                            assert_eq!(eval.naranjo_score, sum, "{per_label:?}");
                                            assert_eq!(eval.naranjo_grade, naranjo_grade(eval.naranjo_score));
                                            assert_eq!(eval.naranjo_items[1].score, expected_q2.0, "{per_label:?}");
                                            assert_eq!(eval.naranjo_items[1].state, expected_q2.1);
                                            assert_eq!(eval.naranjo_items[4].score, expected_q5.0, "{per_label:?}");
                                            assert_eq!(eval.naranjo_items[4].state, expected_q5.1);
                                            let expected_q1 = if matches!(label, "labeled" | "case_report") { 1 } else { 0 };
                                            assert_eq!(eval.naranjo_items[0].score, expected_q1);
                                            assert_eq!(eval.kor_score, eval.kor_items.iter().map(|item| item.score).sum::<i32>());
                                            assert_eq!(eval.kor_grade, kor_grade(eval.kor_score));
                                            if eval.who_grade.starts_with("Certain") {
                                                assert_eq!(per_label.rechallenge_recurred, Some(true));
                                            }
                                        }
                                        checked += 1;
                                      }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    assert_eq!(checked, 39_366);
}

#[test]
fn temporal_state_normalization_variants_agree_with_explicit_effective_state() {
    let states = [
        None,
        Some(TemporalEvidenceState::PlausibleDated),
        Some(TemporalEvidenceState::PlausibleNarrative),
        Some(TemporalEvidenceState::PlausibleWindowOnly),
        Some(TemporalEvidenceState::Contradictory),
        Some(TemporalEvidenceState::MissingSupplementable),
        Some(TemporalEvidenceState::MissingUnverifiable),
    ];
    for temporal_ok in [None, Some(true), Some(false)] {
        for temporal_state in states {
            let mut facts = base_facts();
            facts.temporal_ok = temporal_ok;
            facts.temporal_state = temporal_state;
            facts.dechallenge_improved = Some(true);
            facts.concom_can_explain = Some(false);
            facts.non_drug_explain = Some(false);
            facts.rechallenge_recurred = Some(false);
            facts.label_status = "labeled".into();
            let state = resolve_temporal_state(&facts);
            let effective = effective_temporal_ok(&facts);
            let eval = evaluate_causality(&facts, "clinical", None);
            assert_eq!(eval.temporal_state, state.as_str());
            assert_eq!(eval.who_grade, who_grade(&facts));
            assert_eq!(eval.who_grade, expected_who(state, Some(true), Some(false), Some(false), Some(false)));
            assert_eq!(eval.data_sufficiency, expected_sufficiency(state));
            let expected_kor = match effective {
                Some(true) => 3,
                Some(false) => -3,
                None => 0,
            };
            let expected_naranjo = match effective {
                Some(true) => 2,
                Some(false) => -1,
                None => 0,
            };
            assert_eq!(eval.kor_items[0].score, expected_kor, "ok={temporal_ok:?} state={temporal_state:?}");
            assert_eq!(eval.naranjo_items[1].score, expected_naranjo, "ok={temporal_ok:?} state={temporal_state:?}");
            if matches!(state, TemporalEvidenceState::PlausibleDated | TemporalEvidenceState::PlausibleNarrative) {
                assert_eq!(effective, Some(true));
                assert_eq!(eval.who_grade, "Probable (상당히 확실함)");
            }
            if state == TemporalEvidenceState::Contradictory {
                assert_eq!(effective, Some(false));
                assert_eq!(eval.who_grade, "Unlikely (가능성 적음)");
            }
            if state == TemporalEvidenceState::MissingUnverifiable {
                assert_eq!(effective, None);
                assert_eq!(eval.who_grade, "Unassessable (평가불가)");
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoldenVector {
    name: String,
    facts: ClinicalFacts,
    expected: GoldenExpected,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoldenExpected {
    who_grade: String,
    kor_score: i32,
    kor_grade: String,
    kor_item1_score: i32,
    kor_item1_state: String,
    naranjo_score: i32,
    naranjo_grade: String,
    naranjo_item2_score: i32,
    naranjo_item2_state: String,
    temporal_state: String,
    data_sufficiency: String,
    ctcae_summary: String,
    emr_label_advice: String,
}

#[test]
fn golden_vectors_match_rust_contract() {
    let raw = include_str!("../../src/__tests__/fixtures/causality-golden-vectors.json");
    let vectors: Vec<GoldenVector> = serde_json::from_str(raw).expect("golden vectors json");
    assert!(vectors.len() >= 20);
    for vector in vectors {
        let eval = evaluate_causality(&vector.facts, "clinical", None);
        let expected = &vector.expected;
        assert_eq!(eval.who_grade, expected.who_grade, "{}", vector.name);
        assert_eq!(eval.kor_score, expected.kor_score, "{}", vector.name);
        assert_eq!(eval.kor_grade, expected.kor_grade, "{}", vector.name);
        assert_eq!(eval.kor_items[0].score, expected.kor_item1_score, "{}", vector.name);
        assert_eq!(eval.kor_items[0].state, expected.kor_item1_state, "{}", vector.name);
        assert_eq!(eval.naranjo_score, expected.naranjo_score, "{}", vector.name);
        assert_eq!(eval.naranjo_grade, expected.naranjo_grade, "{}", vector.name);
        assert_eq!(eval.naranjo_items[1].score, expected.naranjo_item2_score, "{}", vector.name);
        assert_eq!(eval.naranjo_items[1].state, expected.naranjo_item2_state, "{}", vector.name);
        assert_eq!(eval.temporal_state, expected.temporal_state, "{}", vector.name);
        assert_eq!(eval.data_sufficiency, expected.data_sufficiency, "{}", vector.name);
        assert_eq!(eval.ctcae_summary, expected.ctcae_summary, "{}", vector.name);
        assert_eq!(eval.emr_label_advice, expected.emr_label_advice, "{}", vector.name);
    }
}
