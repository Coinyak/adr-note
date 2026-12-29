use regex::Regex;
use std::sync::OnceLock;

use crate::lit::mfds_match::plain_lines_with_cells;

/// 미국 라벨 원본(SPL)에서 `ADVERSE REACTIONS` 항목을 가리키는 LOINC 코드.
const ADVERSE_REACTIONS_CODE: &str = r#"code="34084-4""#;

/// 라벨 원본에서 이상반응 항목과 그 하위 항목을 문단·표 행 단위로 읽는다. 앞머리 요약(`excerpt`)은 뺀다.
pub(super) fn adverse_reactions_from_spl(xml: &str) -> Option<String> {
    static SECTION_RE: OnceLock<Regex> = OnceLock::new();
    static EXCERPT_RE: OnceLock<Regex> = OnceLock::new();
    let tags = SECTION_RE.get_or_init(|| Regex::new(r"<(/?)section\b[^>]*>").unwrap());
    let excerpts = EXCERPT_RE.get_or_init(|| Regex::new(r"(?s)<excerpt\b.*?</excerpt>").unwrap());
    let start = xml[..xml.find(ADVERSE_REACTIONS_CODE)?].rfind("<section")?;
    let mut depth = 0;
    let end = tags.captures_iter(&xml[start..]).find_map(|caps| {
        depth += if caps[1].is_empty() { 1 } else { -1 };
        (depth == 0).then(|| caps.get(0).map(|tag| tag.end())).flatten()
    })?;
    plain_lines_with_cells(&excerpts.replace_all(&xml[start..start + end], ""))
}

#[cfg(test)]
mod tests {
    use super::adverse_reactions_from_spl;

    #[test]
    fn reads_the_section_with_its_subsections_and_keeps_tables_apart_from_sentences() {
        let xml = r##"<document><section><code code="34070-3"/><title>4 CONTRAINDICATIONS</title><text><paragraph>Urticaria history</paragraph></text></section>
            <component><section ID="s6"><code code="34084-4" displayName="ADVERSE REACTIONS SECTION"/><title>6 ADVERSE REACTIONS</title>
            <text><paragraph>See <linkHtml href="#a">5.1</linkHtml> for
              Myopathy</paragraph></text><excerpt><highlight><text><paragraph>Highlights only</paragraph></text></highlight></excerpt>
            <component><section><title>6.1 Clinical Trials</title><text><paragraph>Most frequent were headache and nausea.</paragraph>
            <table><caption>Table 1</caption><tbody><tr><td><paragraph>Nausea</paragraph></td><td>3.4</td></tr><tr><td>Myalgia</td><td>2.8</td></tr></tbody></table>
            <list><item>rash</item><item>pruritus</item></list></text></section></component></section></component>
            <section><code code="34073-7"/><title>7 DRUG INTERACTIONS</title></section></document>"##;
        assert_eq!(adverse_reactions_from_spl(xml).as_deref(), Some(
            "6 ADVERSE REACTIONS\nSee 5.1 for Myopathy\n6.1 Clinical Trials\nMost frequent were headache and nausea.\n| Table 1 |\n| Nausea | 3.4 |\n| Myalgia | 2.8 |\nrash\npruritus",
        ));
        assert_eq!(adverse_reactions_from_spl("<document><section><title>1</title></section></document>"), None);
        assert_eq!(adverse_reactions_from_spl(r#"<section><code code="34084-4"/><title>6"#), None);
    }
}
