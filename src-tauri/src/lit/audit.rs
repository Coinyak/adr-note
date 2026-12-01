use crate::lit::{extract_reaction_pubmed_term, resolve_english_generic};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CitationAuditItem {
    pub raw: String,
    pub kind: String,
    pub normalized_id: String,
    pub status: String,
    pub resolved_title: Option<String>,
    pub resolved_year: Option<String>,
    pub url: Option<String>,
    pub reason: String,
    pub checked_at: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExtractedCitation {
    pub raw: String,
    pub kind: String,
    pub normalized_id: String,
    pub context_year: Option<i32>,
}

fn extract_context_year(text: &str, start: usize, end: usize) -> Option<i32> {
    let before: String = text[..start]
        .chars()
        .rev()
        .take(40)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let after: String = text[end..].chars().take(40).collect();
    let re_year = Regex::new(r"\b(19\d\d|20\d\d)\b").unwrap();
    if let Some(caps) = re_year.captures(&after) {
        if let Ok(yr) = caps[1].parse::<i32>() {
            return Some(yr);
        }
    }
    if let Some(caps) = re_year.captures(&before) {
        if let Ok(yr) = caps[1].parse::<i32>() {
            return Some(yr);
        }
    }
    None
}

fn trim_doi_trailing(raw: &str) -> &str {
    raw.trim_end_matches(['.', ',', ';', ':', ')', ']', '\'', '"'])
}

/// 본문·검토의견에서 PMID·PubMed URL·DOI 식별자를 결정론적으로 추출한다(중복 제거, 최대 10건).
pub fn extract_citations(text: &str) -> Vec<ExtractedCitation> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    let re_pubmed_url =
        Regex::new(r"(?i)https?://(?:www\.)?pubmed\.ncbi\.nlm\.nih\.gov/(\d{5,9})/?").unwrap();
    let re_pmid = Regex::new(r"(?i)\bPMID\s*[:#]?\s*(\d{5,9})\b").unwrap();
    let re_pubmed_word = Regex::new(r"(?i)\bPubMed\s+(\d{5,9})\b").unwrap();
    let re_doi = Regex::new(r#"(?i)\b(10\.\d{4,9}/[^\s<>"{}|\\^\[\]`]+)"#).unwrap();

    // (start, end, priority, kind, raw, normalized_id)
    let mut hits: Vec<(usize, usize, u8, &'static str, String, String)> = Vec::new();

    for caps in re_pubmed_url.captures_iter(text) {
        let m = caps.get(0).unwrap();
        let id = caps[1].to_string();
        hits.push((m.start(), m.end(), 0, "pmid", m.as_str().to_string(), id));
    }
    for caps in re_pmid.captures_iter(text) {
        let m = caps.get(0).unwrap();
        let id = caps[1].to_string();
        hits.push((m.start(), m.end(), 1, "pmid", m.as_str().to_string(), id));
    }
    for caps in re_pubmed_word.captures_iter(text) {
        let m = caps.get(0).unwrap();
        let id = caps[1].to_string();
        hits.push((m.start(), m.end(), 2, "pmid", m.as_str().to_string(), id));
    }
    for caps in re_doi.captures_iter(text) {
        let m = caps.get(1).unwrap();
        let cleaned = trim_doi_trailing(m.as_str());
        if cleaned.len() > 7 {
            let end = m.start() + cleaned.len();
            hits.push((
                m.start(),
                end,
                3,
                "doi",
                cleaned.to_string(),
                cleaned.to_ascii_lowercase(),
            ));
        }
    }

    hits.sort_by_key(|h| (h.0, h.2));

    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut out: Vec<ExtractedCitation> = Vec::new();
    for (start, end, _, kind, raw, normalized_id) in hits {
        if !seen.insert((kind.to_string(), normalized_id.clone())) {
            continue;
        }
        out.push(ExtractedCitation {
            raw,
            kind: kind.to_string(),
            normalized_id,
            context_year: extract_context_year(text, start, end),
        });
        if out.len() >= 10 {
            break;
        }
    }
    out
}

fn collect_expected_ascii_tokens(expected_terms: &[String]) -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    let mut push_phrase = |phrase: &str| {
        for raw in phrase.split(|c: char| !c.is_ascii_alphanumeric() && c != '-') {
            let trimmed = raw.trim_matches('-').to_ascii_lowercase();
            if trimmed.len() < 3 || trimmed.chars().any(|c| c.is_ascii_digit()) {
                continue;
            }
            if matches!(
                trimmed.as_str(),
                "ctcae" | "sae" | "adr" | "grade" | "reaction" | "syndrome" | "disease"
            ) {
                continue;
            }
            if !tokens.contains(&trimmed) {
                tokens.push(trimmed);
            }
        }
    };

    for raw in expected_terms {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(en) = resolve_english_generic(trimmed, None) {
            push_phrase(&en);
        }
        if let Some(rx) = extract_reaction_pubmed_term(Some(trimmed)) {
            push_phrase(&rx);
        }
        push_phrase(trimmed);
    }
    tokens
}

pub fn evaluate_resolved_metadata(
    cit: &ExtractedCitation,
    title: &str,
    year: Option<i32>,
    expected_terms: &[String],
) -> (String, String) {
    if let (Some(cy), Some(ry)) = (cit.context_year, year) {
        if (cy - ry).abs() >= 2 {
            return (
                "mismatch".to_string(),
                format!("본문 표기 연도({cy})와 실제 출판 연도({ry})가 다릅니다."),
            );
        }
    }
    let tokens = collect_expected_ascii_tokens(expected_terms);
    if !tokens.is_empty() && title.split_whitespace().count() >= 3 {
        let low_title = title.to_ascii_lowercase();
        if !tokens.iter().any(|tok| low_title.contains(tok.as_str())) {
            return (
                "mismatch".to_string(),
                "문헌 제목에서 사례의 의심약 또는 이상반응 관련 키워드가 확인되지 않습니다."
                    .to_string(),
            );
        }
    }
    (
        "ok".to_string(),
        "공식 서지 DB에서 실존 문헌과 문맥을 확인했습니다.".to_string(),
    )
}

fn extract_year_digits(raw: &str) -> Option<i32> {
    let bytes = raw.as_bytes();
    for win in bytes.windows(4) {
        if win.iter().all(|b| b.is_ascii_digit()) {
            if let Ok(s) = std::str::from_utf8(win) {
                if let Ok(yr) = s.parse::<i32>() {
                    return Some(yr);
                }
            }
        }
    }
    None
}

pub fn parse_pubmed_audit_item(
    cit: &ExtractedCitation,
    summary: &serde_json::Value,
    expected_terms: &[String],
    checked_at: &str,
) -> CitationAuditItem {
    let entry = &summary["result"][&cit.normalized_id];
    let has_error = !entry["error"].is_null();
    let title = entry["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let Some(title) = (if entry.is_object() && !has_error {
        title
    } else {
        None
    }) else {
        return CitationAuditItem {
            raw: cit.raw.clone(),
            kind: cit.kind.clone(),
            normalized_id: cit.normalized_id.clone(),
            status: "fabricated".to_string(),
            resolved_title: None,
            resolved_year: None,
            url: Some(format!(
                "https://pubmed.ncbi.nlm.nih.gov/{}/",
                cit.normalized_id
            )),
            reason: format!(
                "PubMed에서 PMID {} 문헌을 찾을 수 없습니다.",
                cit.normalized_id
            ),
            checked_at: checked_at.to_string(),
        };
    };

    let year = entry["pubdate"].as_str().and_then(extract_year_digits);
    let (status, reason) = evaluate_resolved_metadata(cit, title, year, expected_terms);
    CitationAuditItem {
        raw: cit.raw.clone(),
        kind: cit.kind.clone(),
        normalized_id: cit.normalized_id.clone(),
        status,
        resolved_title: Some(title.to_string()),
        resolved_year: year.map(|y| y.to_string()),
        url: Some(format!(
            "https://pubmed.ncbi.nlm.nih.gov/{}/",
            cit.normalized_id
        )),
        reason,
        checked_at: checked_at.to_string(),
    }
}

fn extract_crossref_year(msg: &serde_json::Value) -> Option<i32> {
    for key in ["issued", "published", "published-print", "published-online", "created"] {
        if let Some(yr) = msg[key]["date-parts"][0][0].as_i64() {
            if (1800..=2100).contains(&yr) {
                return Some(yr as i32);
            }
        }
    }
    None
}

pub fn parse_crossref_audit_item(
    cit: &ExtractedCitation,
    status_code: Option<u16>,
    json: Option<&serde_json::Value>,
    expected_terms: &[String],
    checked_at: &str,
) -> CitationAuditItem {
    let doi_url = format!("https://doi.org/{}", cit.normalized_id);
    if status_code == Some(404) {
        return CitationAuditItem {
            raw: cit.raw.clone(),
            kind: cit.kind.clone(),
            normalized_id: cit.normalized_id.clone(),
            status: "fabricated".to_string(),
            resolved_title: None,
            resolved_year: None,
            url: Some(doi_url),
            reason: format!(
                "CrossRef에서 DOI {} 문헌을 찾을 수 없습니다.",
                cit.normalized_id
            ),
            checked_at: checked_at.to_string(),
        };
    }

    let Some(root) = json.filter(|_| status_code == Some(200)) else {
        return CitationAuditItem {
            raw: cit.raw.clone(),
            kind: cit.kind.clone(),
            normalized_id: cit.normalized_id.clone(),
            status: "unverified".to_string(),
            resolved_title: None,
            resolved_year: None,
            url: Some(doi_url),
            reason: "CrossRef 응답을 확인할 수 없어 추후 다시 확인해야 합니다.".to_string(),
            checked_at: checked_at.to_string(),
        };
    };

    let msg = &root["message"];
    let title = msg["title"][0]
        .as_str()
        .or_else(|| msg["container-title"][0].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let Some(title) = title else {
        return CitationAuditItem {
            raw: cit.raw.clone(),
            kind: cit.kind.clone(),
            normalized_id: cit.normalized_id.clone(),
            status: "unverified".to_string(),
            resolved_title: None,
            resolved_year: None,
            url: Some(doi_url),
            reason: "CrossRef 메타데이터에서 논문 제목을 읽지 못했습니다.".to_string(),
            checked_at: checked_at.to_string(),
        };
    };

    let year = extract_crossref_year(msg);
    let (status, reason) = evaluate_resolved_metadata(cit, title, year, expected_terms);
    CitationAuditItem {
        raw: cit.raw.clone(),
        kind: cit.kind.clone(),
        normalized_id: cit.normalized_id.clone(),
        status,
        resolved_title: Some(title.to_string()),
        resolved_year: year.map(|y| y.to_string()),
        url: Some(doi_url),
        reason,
        checked_at: checked_at.to_string(),
    }
}

/// 본문·검토의견의 PMID·DOI를 공식 PubMed/CrossRef API와 대조해 감사 결과만 반환한다(원문 무변경).
pub async fn audit_citations(text: &str, expected_terms: &[String]) -> Vec<CitationAuditItem> {
    let citations = extract_citations(text);
    if citations.is_empty() {
        return Vec::new();
    }

    let checked_at = chrono::Utc::now().to_rfc3339();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .user_agent("ADR-Note/0.1 (mailto:support@adr-note.local)")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let pmid_ids: Vec<String> = citations
        .iter()
        .filter(|c| c.kind == "pmid")
        .map(|c| c.normalized_id.clone())
        .collect();

    let pubmed_summary: Option<serde_json::Value> = if !pmid_ids.is_empty() {
        let ncbi_key_param = crate::llm::load_secret("ncbi_pubmed_api_key")
            .ok()
            .flatten()
            .map(|k| format!("&api_key={}", urlencoding::encode(k.trim())))
            .unwrap_or_default();
        let url = format!(
            "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id={}&retmode=json{}",
            pmid_ids.join(","),
            ncbi_key_param
        );
        match client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => resp.json::<serde_json::Value>().await.ok(),
            _ => None,
        }
    } else {
        None
    };

    let mut doi_results: HashMap<String, (Option<u16>, Option<serde_json::Value>)> = HashMap::new();
    for cit in citations.iter().filter(|c| c.kind == "doi") {
        let url = format!(
            "https://api.crossref.org/works/{}",
            urlencoding::encode(&cit.normalized_id)
        );
        let entry = match client.get(&url).send().await {
            Ok(resp) => {
                let code = resp.status().as_u16();
                let json = if resp.status().is_success() {
                    resp.json::<serde_json::Value>().await.ok()
                } else {
                    None
                };
                (Some(code), json)
            }
            Err(_) => (None, None),
        };
        doi_results.insert(cit.normalized_id.clone(), entry);
    }

    citations
        .iter()
        .map(|cit| {
            if cit.kind == "pmid" {
                match &pubmed_summary {
                    Some(summary) => {
                        parse_pubmed_audit_item(cit, summary, expected_terms, &checked_at)
                    }
                    None => CitationAuditItem {
                        raw: cit.raw.clone(),
                        kind: cit.kind.clone(),
                        normalized_id: cit.normalized_id.clone(),
                        status: "unverified".to_string(),
                        resolved_title: None,
                        resolved_year: None,
                        url: Some(format!(
                            "https://pubmed.ncbi.nlm.nih.gov/{}/",
                            cit.normalized_id
                        )),
                        reason: "PubMed 서버 응답을 확인하지 못해 추후 다시 확인해야 합니다."
                            .to_string(),
                        checked_at: checked_at.clone(),
                    },
                }
            } else {
                let (code, json) = doi_results
                    .get(&cit.normalized_id)
                    .map(|(c, j)| (*c, j.as_ref()))
                    .unwrap_or((None, None));
                parse_crossref_audit_item(cit, code, json, expected_terms, &checked_at)
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_deduplicated_pmids_and_dois_without_matching_dates_or_reg_no() {
        let text = "등록번호 2405-8831 환자에서 2026-05-21 투여 후 PubMed 12345678 (2024) 및 \
                    https://pubmed.ncbi.nlm.nih.gov/12345678/ 와 PMID: 87654321, \
                    DOI 10.1056/NEJMoa2024001. 를 참고함.";
        let found = extract_citations(text);
        assert_eq!(found.len(), 3);
        assert_eq!(found[0].kind, "pmid");
        assert_eq!(found[0].normalized_id, "12345678");
        assert_eq!(found[0].context_year, Some(2024));
        assert_eq!(found[1].normalized_id, "87654321");
        assert_eq!(found[2].kind, "doi");
        assert_eq!(found[2].normalized_id, "10.1056/nejmoa2024001");
        assert!(extract_citations("일반 검토의견 10.5mg 투여 후 회복됨").is_empty());
    }

    #[test]
    fn evaluates_pubmed_audit_statuses_correctly() {
        let expected = vec!["daratumumab".to_string(), "주입관련반응".to_string()];
        let ok_cit = ExtractedCitation {
            raw: "PMID: 11111111".into(),
            kind: "pmid".into(),
            normalized_id: "11111111".into(),
            context_year: Some(2024),
        };
        let mismatch_year_cit = ExtractedCitation {
            raw: "PMID: 11111111".into(),
            kind: "pmid".into(),
            normalized_id: "11111111".into(),
            context_year: Some(2019),
        };
        let off_topic_cit = ExtractedCitation {
            raw: "PMID: 22222222".into(),
            kind: "pmid".into(),
            normalized_id: "22222222".into(),
            context_year: None,
        };
        let fabricated_cit = ExtractedCitation {
            raw: "PMID: 99999999".into(),
            kind: "pmid".into(),
            normalized_id: "99999999".into(),
            context_year: None,
        };

        let summary = serde_json::json!({
            "result": {
                "11111111": {
                    "title": "Daratumumab infusion reaction management in myeloma.",
                    "pubdate": "2024 Mar"
                },
                "22222222": {
                    "title": "Dietary sodium intake and hypertension outcomes in adults.",
                    "pubdate": "2023 Jan"
                },
                "99999999": {
                    "error": "cannot get document summary"
                }
            }
        });

        let ok_res = parse_pubmed_audit_item(&ok_cit, &summary, &expected, "2026-12-01T00:00:00Z");
        assert_eq!(ok_res.status, "ok");

        let yr_res =
            parse_pubmed_audit_item(&mismatch_year_cit, &summary, &expected, "2026-12-01T00:00:00Z");
        assert_eq!(yr_res.status, "mismatch");

        let topic_res =
            parse_pubmed_audit_item(&off_topic_cit, &summary, &expected, "2026-12-01T00:00:00Z");
        assert_eq!(topic_res.status, "mismatch");

        let fab_res =
            parse_pubmed_audit_item(&fabricated_cit, &summary, &expected, "2026-12-01T00:00:00Z");
        assert_eq!(fab_res.status, "fabricated");
    }

    #[test]
    fn evaluates_crossref_doi_ok_fabricated_and_unverified() {
        let expected = vec!["acetaminophen".to_string(), "발진".to_string()];
        let cit = ExtractedCitation {
            raw: "10.1000/test.doi".into(),
            kind: "doi".into(),
            normalized_id: "10.1000/test.doi".into(),
            context_year: Some(2024),
        };
        let payload = serde_json::json!({
            "message": {
                "title": ["Acetaminophen-induced cutaneous rash case series"],
                "issued": { "date-parts": [[2024, 5]] }
            }
        });
        assert_eq!(
            parse_crossref_audit_item(&cit, Some(200), Some(&payload), &expected, "t").status,
            "ok"
        );
        assert_eq!(
            parse_crossref_audit_item(&cit, Some(404), None, &expected, "t").status,
            "fabricated"
        );
        assert_eq!(
            parse_crossref_audit_item(&cit, Some(503), None, &expected, "t").status,
            "unverified"
        );
        assert_eq!(
            parse_crossref_audit_item(&cit, None, None, &expected, "t").status,
            "unverified"
        );
    }
}
