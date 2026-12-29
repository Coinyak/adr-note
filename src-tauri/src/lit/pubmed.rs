use regex::Regex;
use std::collections::HashMap;
use std::sync::OnceLock;

use super::mfds_match::plain_lines;
use super::LiteratureItem;

fn extract_year_from_pubdate(pubdate: &str) -> Option<&str> {
    let bytes = pubdate.as_bytes();
    for win in bytes.windows(4) {
        if win.iter().all(|b| b.is_ascii_digit()) {
            return std::str::from_utf8(win).ok();
        }
    }
    None
}

/// PubMed esummary JSON에서 모든 문헌 항목을 추출한다. 초록이 있으면 함께 담는다.
pub(super) fn parse_pubmed_summaries(
    en: &str,
    pmids: &[String],
    summary: &serde_json::Value,
    abstracts: &HashMap<String, String>,
) -> Vec<LiteratureItem> {
    let mut items = Vec::new();
    for pmid in pmids {
        let entry = &summary["result"][pmid];
        let Some(title) = entry["title"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let source = entry["source"].as_str().map(str::trim).filter(|s| !s.is_empty());
        let year = entry["pubdate"].as_str().and_then(extract_year_from_pubdate);
        let quote = match (source, year) {
            (Some(src), Some(yr)) => format!("{title} ({src}, {yr})"),
            (Some(src), None) => format!("{title} ({src})"),
            (None, Some(yr)) => format!("{title} ({yr})"),
            (None, None) => title.to_string(),
        };
        items.push(LiteratureItem {
            drug: format!("{en} (PubMed)"),
            role: "3순위 · PubMed (NCBI)".into(),
            status: "학술 문헌".into(),
            quote,
            source_label: format!("PubMed {pmid} ↗"),
            url: format!("https://pubmed.ncbi.nlm.nih.gov/{pmid}/"),
            abstract_text: abstracts.get(pmid).cloned(),
        });
    }
    items
}

/// PubMed efetch XML에서 PMID별 초록을 읽는다. 다른 언어로 옮긴 초록(`OtherAbstract`)은 쓰지 않는다.
pub(super) fn abstracts_from_xml(xml: &str) -> HashMap<String, String> {
    static PMID_RE: OnceLock<Regex> = OnceLock::new();
    static ABSTRACT_RE: OnceLock<Regex> = OnceLock::new();
    static PART_RE: OnceLock<Regex> = OnceLock::new();
    let pmid = PMID_RE.get_or_init(|| Regex::new(r"<PMID\b[^>]*>(\d+)</PMID>").unwrap());
    let whole = ABSTRACT_RE.get_or_init(|| Regex::new(r"(?s)<Abstract>(.*?)</Abstract>").unwrap());
    let parts = PART_RE.get_or_init(|| Regex::new(r#"(?s)<AbstractText\b([^>]*)>(.*?)</AbstractText>"#).unwrap());
    xml.split("<PubmedArticle>")
        .skip(1)
        .filter_map(|article| {
            let id = pmid.captures(article)?[1].to_string();
            let text: Vec<String> = parts
                .captures_iter(whole.captures(article)?.get(1)?.as_str())
                .filter_map(|part| {
                    let body = plain_lines(&part[2])?.replace('\n', " ");
                    let label = part[1].split_once("Label=\"").and_then(|(_, rest)| rest.split_once('"')).map(|(label, _)| label);
                    Some(label.map_or(body.clone(), |label| format!("{label}: {body}")))
                })
                .collect();
            (!text.is_empty()).then(|| (id, text.join("\n")))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{abstracts_from_xml, parse_pubmed_summaries};

    #[test]
    fn keeps_each_abstract_with_its_own_paper() {
        let xml = r#"<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID Version="1">11</PMID><Article><Abstract>
            <AbstractText Label="CASE" NlmCategory="RESULTS">ALT rose to
              <i>10</i> times &amp; fell after withdrawal.</AbstractText><AbstractText>Rechallenge was avoided.</AbstractText>
            <CopyrightInformation>(c) Synthetic</CopyrightInformation></Abstract></Article>
            <OtherAbstract><AbstractText>Traduction</AbstractText></OtherAbstract></MedlineCitation></PubmedArticle>
            <PubmedArticle><MedlineCitation><PMID>12</PMID></MedlineCitation></PubmedArticle></PubmedArticleSet>"#;
        let abstracts = abstracts_from_xml(xml);
        assert_eq!(abstracts["11"], "CASE: ALT rose to 10 times & fell after withdrawal.\nRechallenge was avoided.");
        assert_eq!(abstracts.len(), 1);
        let summary = serde_json::json!({ "result": {
            "11": { "title": "Synthetic case", "source": "J Test", "pubdate": "2024 Jan" }, "12": { "title": "No abstract" }
        } });
        let items = parse_pubmed_summaries("synthetic", &["11".into(), "12".into()], &summary, &abstracts);
        assert_eq!(items[0].quote, "Synthetic case (J Test, 2024)");
        assert!(items[0].abstract_text.is_some() && items[1].abstract_text.is_none());
    }
}
