use super::spl::adverse_reactions_from_spl;
use super::{select_reaction_paragraph, LiteratureItem};

/// 한 번의 문헌 조회에서 함께 쓰는 값.
pub(super) struct FdaLookup<'a, R: Fn(String)> {
    pub client: &'a reqwest::Client,
    pub key_param: &'a str,
    pub reaction_hint: Option<&'a str>,
    pub report: &'a R,
}

impl<R: Fn(String)> FdaLookup<'_, R> {
    /// 조건에 맞는 라벨을 찾아 이상반응 본문을 근거 항목으로 만든다.
    pub(super) async fn label_item(
        &self,
        field: &str,
        name: &str,
        matches: impl Fn(&serde_json::Value) -> bool,
    ) -> Option<LiteratureItem> {
        let response = self.client.get(openfda_label_search_url(field, name, self.key_param)).send().await.ok()?;
        let json: serde_json::Value = response.error_for_status().ok()?.json().await.ok()?;
        let (label, paragraph) = select_openfda_label(
            json["results"].as_array()?,
            |label| matches(label) && label["id"].is_string(),
            self.reaction_hint,
        )?;
        let item = |quote: &str, source: &str, url: String| LiteratureItem {
            drug: format!("{name} ({source})"),
            role: "2순위 · FDA 라벨".into(),
            status: "외부 공신력 문헌 ✓".into(),
            quote: format!("“{quote}”"),
            source_label: format!("{source} ({name}) ↗"),
            url,
            abstract_text: None,
        };
        // openFDA 본문은 표와 문장이 한 줄로 이어져 문장 앞부분을 알 수 없다. 같은 라벨의 원본에서 읽고, 받지 못할 때만 쓴다.
        if let Some(set_id) = label["set_id"].as_str().map(urlencoding::encode) {
            (self.report)(format!("DailyMed 라벨 원본 조회 · {name}"));
            if let Some(text) = self.original_text(&set_id).await {
                return Some(item(&text, "DailyMed", format!("https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid={set_id}")));
            }
        }
        let id = urlencoding::encode(label["id"].as_str().unwrap_or_default()).into_owned();
        Some(item(&paragraph, "OpenFDA", format!("https://api.fda.gov/drug/label.json?search=id:%22{id}%22")))
    }

    async fn original_text(&self, set_id: &str) -> Option<String> {
        let url = format!("https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/{set_id}.xml");
        let response = self.client.get(url).timeout(std::time::Duration::from_secs(15)).send().await.ok()?;
        adverse_reactions_from_spl(&response.error_for_status().ok()?.text().await.ok()?)
    }
}

/// OpenFDA returns a single label unless a page size is requested. Several labels
/// can match one ingredient and only a later one may contain a parsed reaction
/// paragraph, so always request a small page explicitly.
pub(super) fn openfda_label_search_url(field: &str, value: &str, key_param: &str) -> String {
    format!(
        "https://api.fda.gov/drug/label.json?search=openfda.{field}:%22{}%22&limit=3{}",
        urlencoding::encode(value),
        key_param
    )
}

/// Choose the first matching label that actually has a reaction paragraph.
/// The caller controls field matching because generic and brand fallbacks differ.
pub(super) fn select_openfda_label<'a>(
    results: &'a [serde_json::Value],
    matches: impl Fn(&serde_json::Value) -> bool,
    reaction_hint: Option<&str>,
) -> Option<(&'a serde_json::Value, String)> {
    for label in results {
        if !matches(label) {
            continue;
        }
        if let Some(paragraph) = select_reaction_paragraph(label, reaction_hint) {
            return Some((label, paragraph));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openfda_returns_the_selected_paragraph_without_truncation() {
        let long_paragraph = "Synthetic evidence ".repeat(50);
        let results = vec![serde_json::json!({
            "id": "long",
            "openfda": { "generic_name": ["synthetic"] },
            "adverse_reactions": [long_paragraph],
        })];
        let (_, quote) = select_openfda_label(&results, |_| true, None).unwrap();
        assert!(quote.len() > 420);
        assert!(quote.ends_with("Synthetic evidence "));
    }

    #[test]
    fn openfda_requests_three_labels_and_skips_unparsable_candidates() {
        let url = openfda_label_search_url("generic_name", "ibuprofen", "&api_key=test");
        assert!(url.contains("limit=3"));
        assert!(url.contains("openfda.generic_name"));

        let results = vec![
            serde_json::json!({ "id": "first", "openfda": { "generic_name": ["ibuprofen"] } }),
            serde_json::json!({
                "id": "second",
                "openfda": { "generic_name": ["ibuprofen"] },
                "adverse_reactions": [],
            }),
            serde_json::json!({
                "id": "third",
                "openfda": { "generic_name": ["ibuprofen"] },
                "adverse_reactions": ["Synthetic rash after ibuprofen."],
            }),
        ];
        let (label, quote) = select_openfda_label(&results, |label| label["id"].is_string(), None)
            .expect("third label has a parsable paragraph");
        assert_eq!(label["id"], "third");
        assert!(quote.contains("Synthetic rash after ibuprofen."));
    }

}
