use super::select_reaction_paragraph;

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
