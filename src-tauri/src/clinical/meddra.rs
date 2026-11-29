use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MeddraLltEntry {
    pub code: String,
    pub term: String,
    pub pt_code: String,
    pub currency: String,
    pub lang: String,
}

pub fn parse_meddra_llt_asc(raw: &str, lang: &str) -> Vec<MeddraLltEntry> {
    let cleaned = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let mut entries = Vec::new();
    for line in cleaned.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let no_trailing = trimmed.trim_end_matches('$');
        let fields: Vec<&str> = no_trailing.split('$').collect();
        if fields.len() < 3 {
            continue;
        }
        let code = fields[0].trim();
        let term = fields[1].trim();
        let pt_code = fields[2].trim();
        let currency = fields
            .get(9)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .or_else(|| fields.last().map(|s| s.trim()))
            .unwrap_or("Y");

        if code.len() == 8 && !term.is_empty() && currency.eq_ignore_ascii_case("Y") {
            entries.push(MeddraLltEntry {
                code: code.to_string(),
                term: term.to_string(),
                pt_code: pt_code.to_string(),
                currency: "Y".to_string(),
                lang: lang.to_string(),
            });
        }
    }
    entries
}

pub fn format_meddra_ko_code(term: &str, code: &str) -> String {
    let t = term.trim();
    let c = code.trim();
    if c.is_empty() || t.contains(c) {
        t.to_string()
    } else {
        format!("{t}({c})")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_official_dollar_delimited_llt_asc_and_filters_non_current() {
        let raw = "\u{feff}10051792$주입관련반응$10051792$$$$$$$Y$\n10099999$비현재용어$10099999$$$$$$$N$\n10021097$저혈압$10021097$$$$$$$Y$";
        let entries = parse_meddra_llt_asc(raw, "ko");
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].code, "10051792");
        assert_eq!(entries[0].term, "주입관련반응");
        assert_eq!(entries[1].code, "10021097");
        assert_eq!(format_meddra_ko_code(&entries[0].term, &entries[0].code), "주입관련반응(10051792)");
    }
}
