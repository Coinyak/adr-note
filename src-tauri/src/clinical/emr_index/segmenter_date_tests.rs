use super::*;

#[test]
fn new_block_leading_date_updates_date_and_clears_previous_time() {
    for block_line in [
        "2026-09-08 발진 발생",
        "- 2026-09-08 발진 발생",
        "· 2026-09-08 발진 발생",
    ] {
        let raw =
            format!("간호일지 (2026-09-01 08:00)\n특이 소견 없음.\n\n{block_line}\n경과 관찰.\n");
        let (spans, _, _) = segment_emr(&raw, "src_block", "case_block");
        assert_eq!(concat_spans(&spans), raw);
        let rash = spans
            .iter()
            .find(|s| s.raw_excerpt.contains("발진 발생"))
            .unwrap();
        assert_eq!(rash.event_date.as_deref(), Some("2026-09-08"));
        assert_eq!(rash.event_time.as_deref(), None);
    }
}

#[test]
fn date_directly_beneath_note_section_preserves_document_date() {
    let raw = "외래경과 작성과: 합성내과 (2026-12-01)\n소견\n2024-05-10 과거 시술 이력 확인.\n";
    let (spans, _, _) = segment_emr(raw, "src_inline", "case_inline");
    assert_eq!(concat_spans(&spans), raw);
    let note = spans
        .iter()
        .find(|s| s.raw_excerpt.contains("과거 시술"))
        .unwrap();
    assert_eq!(note.event_date.as_deref(), Some("2026-12-01"));
}

#[test]
fn label_date_clears_old_time_and_bracket_datetime_and_nursing_note_are_preserved() {
    let raw = concat!(
        "간호일지 (2026-12-01 08:00)\n\n",
        "09:30 합성약 투여\n\n",
        "작성일자: 2026-12-08\n",
        "증상 확인.\n\n",
        "[2026-12-08 09:30]\n",
        "발진 관찰.\n",
    );
    let (spans, _, _) = segment_emr(raw, "src_headers", "case_headers");
    assert_eq!(concat_spans(&spans), raw);
    let nursing = spans
        .iter()
        .find(|s| s.raw_excerpt.contains("09:30 합성약 투여"))
        .unwrap();
    let label = spans
        .iter()
        .find(|s| s.raw_excerpt.contains("작성일자: 2026-12-08"))
        .unwrap();
    let bracket = spans
        .iter()
        .find(|s| s.raw_excerpt.contains("[2026-12-08 09:30]"))
        .unwrap();

    assert_eq!(nursing.event_date.as_deref(), Some("2026-12-01"));
    assert_eq!(nursing.event_time.as_deref(), Some("09:30"));
    assert_eq!(label.event_date.as_deref(), Some("2026-12-08"));
    assert_eq!(label.event_time.as_deref(), None);
    assert_eq!(bracket.event_date.as_deref(), Some("2026-12-08"));
    assert_eq!(bracket.event_time.as_deref(), Some("09:30"));
}

#[test]
fn history_section_ignores_date_after_blank_line_until_next_section() {
    for (section, follow_up) in [
        ("Past History", None),
        ("과거력", Some("2026-09-09 발진 관찰.\n")),
    ] {
        let mut raw = format!(
            "입원초진 작성과: 합성내과 (2026-09-08)\n{section}\n합성질환\n\n2024-05-10 합성시술 시행.\n\nAssessment\n"
        );
        if let Some(extra) = follow_up {
            raw.push('\n');
            raw.push_str(extra);
        }
        let (spans, _, _) = segment_emr(&raw, "src_ph", "case_ph");
        assert_eq!(concat_spans(&spans), raw);
        let past = spans
            .iter()
            .find(|s| s.raw_excerpt.contains("2024-05-10"))
            .unwrap();
        let assessment = spans
            .iter()
            .find(|s| s.raw_excerpt.contains("Assessment"))
            .unwrap();
        assert_eq!(past.event_date.as_deref(), Some("2026-09-08"));
        assert_eq!(assessment.event_date.as_deref(), Some("2026-09-08"));
        if follow_up.is_some() {
            let next = spans
                .iter()
                .find(|s| s.raw_excerpt.contains("2026-09-09"))
                .unwrap();
            assert_eq!(next.event_date.as_deref(), Some("2026-09-09"));
        }
    }
}

#[test]
fn dateless_doc_keyword_line_does_not_clear_event_date() {
    let raw =
        "간호일지 (2026-09-08)\n09:00 상태 확인.\n응급실 방문력 있다고 함.\n10:00 발진 관찰.\n";
    let (spans, _, _) = segment_emr(raw, "src_keep_date", "case_keep_date");
    assert_eq!(concat_spans(&spans), raw);
    let visit = spans
        .iter()
        .find(|s| s.raw_excerpt.contains("응급실 방문력"))
        .unwrap();
    let rash = spans
        .iter()
        .find(|s| s.raw_excerpt.contains("10:00 발진 관찰"))
        .unwrap();
    assert_eq!(visit.event_date.as_deref(), Some("2026-09-08"));
    assert_eq!(rash.event_date.as_deref(), Some("2026-09-08"));
    assert_eq!(rash.event_time.as_deref(), None);
}
