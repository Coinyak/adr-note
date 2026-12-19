use regex::Regex;
use std::sync::OnceLock;

use super::strip_korean_salts;

/// 식약처 API·허가사항 HTML에서 자주 나오는 엔티티를 일반 텍스트로 되돌린다.
/// `&nbsp;`가 그대로 남아 약물명 매칭과 화면 인용을 깨뜨리지 않게 한다.
pub fn decode_html_entities(input: &str) -> String {
    static NAMED_RE: OnceLock<Regex> = OnceLock::new();
    static NUMERIC_RE: OnceLock<Regex> = OnceLock::new();
    let named = NAMED_RE.get_or_init(|| {
        Regex::new(r"(?i)&(nbsp|amp|lt|gt|quot|apos|middot|times|plusmn|deg|ndash|mdash|lsquo|rsquo|ldquo|rdquo|hellip|frasl);").unwrap()
    });
    let numeric = NUMERIC_RE
        .get_or_init(|| Regex::new(r"&#([xX][0-9a-fA-F]+|\d+);").unwrap());
    let after_named = named.replace_all(input, |caps: &regex::Captures| {
        let raw = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        match raw.to_lowercase().as_str() {
            "nbsp" => " ".to_string(),
            "amp" => "&".into(),
            "lt" => "<".into(),
            "gt" => ">".into(),
            "quot" => "\"".into(),
            "apos" => "'".into(),
            "middot" => "·".into(),
            "times" => "×".into(),
            "plusmn" => "±".into(),
            "deg" => "°".into(),
            "ndash" => "–".into(),
            "mdash" => "—".into(),
            "lsquo" => "‘".into(),
            "rsquo" => "’".into(),
            "ldquo" => "“".into(),
            "rdquo" => "”".into(),
            "hellip" => "…".into(),
            "frasl" => "/".into(),
            _ => format!("&{raw};"),
        }
    });
    numeric
        .replace_all(&after_named, |caps: &regex::Captures<'_>| {
            let raw = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            let code = if let Some(hex) = raw.strip_prefix(['x', 'X']) {
                u32::from_str_radix(hex, 16).ok()
            } else {
                raw.parse::<u32>().ok()
            };
            code.and_then(char::from_u32)
                .map(|ch| ch.to_string())
                .unwrap_or_else(|| caps.get(0).map(|m| m.as_str()).unwrap_or("").to_string())
        })
        .into_owned()
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 식약처 허가사항 XML은 본문을 `<![CDATA[...]]>`로 감싼다. CDATA 안의 글자를
/// 태그 제거 과정이 함께 지우지 않도록 먼저 껍데기만 벗겨 낸다.
fn strip_markup(input: &str, re_tags: &Regex) -> String {
    static CDATA_RE: OnceLock<Regex> = OnceLock::new();
    let cdata = CDATA_RE.get_or_init(|| Regex::new(r"(?s)<!\[CDATA\[(.*?)\]\]>").unwrap());
    let unwrapped = cdata.replace_all(input, "$1");
    re_tags.replace_all(&unwrapped, " ").into_owned()
}

pub fn slice_adverse_reactions_from_doc(xml_or_html: &str, max_chars: usize) -> Option<String> {
    let re_article = Regex::new(r"(?is)<ARTICLE[^>]*title=['\x22][^'\x22]*이상반응[^'\x22]*['\x22][^>]*>(.*?)</ARTICLE>").unwrap();
    let raw_section = if let Some(caps) = re_article.captures(xml_or_html) {
        caps[1].to_string()
    } else {
        let pos = xml_or_html.find("이상반응")?;
        let mut end = (pos + 4000).min(xml_or_html.len());
        while !xml_or_html.is_char_boundary(end) && end < xml_or_html.len() {
            end += 1;
        }
        xml_or_html[pos..end].to_string()
    };

    let re_tags = Regex::new(r"<[^>]+>").unwrap();
    let plain = strip_markup(&raw_section, &re_tags);
    let decoded = decode_html_entities(&plain);
    let normalized = collapse_whitespace(&decoded);
    if normalized.is_empty() {
        return None;
    }
    Some(normalized.chars().take(max_chars).collect())
}

fn normalize_ko_units_and_space(raw: &str) -> String {
    let replaced = raw
        .replace("밀리그램", "mg")
        .replace("밀리그람", "mg")
        .replace("마이크로그램", "mcg")
        .replace("마이크로그람", "mcg")
        .replace("밀리리터", "ml")
        .replace("미리리터", "ml")
        .replace("그램", "g")
        .replace("그람", "g");
    replaced.to_lowercase()
}

fn extract_strength_token(text: &str) -> Option<String> {
    let norm = normalize_ko_units_and_space(text);
    let re = Regex::new(r"(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu)(?:\s*/\s*(\d+(?:\.\d+)?)\s*(ml|l))?").ok()?;
    let caps = re.captures(&norm)?;
    let num = caps.get(1)?.as_str();
    let unit = caps.get(2)?.as_str();
    if let (Some(d_num), Some(d_unit)) = (caps.get(3), caps.get(4)) {
        Some(format!("{num}{unit}/{}{}", d_num.as_str(), d_unit.as_str()))
    } else {
        Some(format!("{num}{unit}"))
    }
}

fn extract_strength_tokens(text: &str) -> Vec<String> {
    let norm = normalize_ko_units_and_space(text);
    let Ok(re) = Regex::new(r"(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|iu)(?:\s*/\s*(\d+(?:\.\d+)?)\s*(ml|l))?") else {
        return Vec::new();
    };
    re.captures_iter(&norm)
        .filter_map(|caps| {
            let num = caps.get(1)?.as_str();
            let unit = caps.get(2)?.as_str();
            match (caps.get(3), caps.get(4)) {
                (Some(d_num), Some(d_unit)) => {
                    Some(format!("{num}{unit}/{}{}", d_num.as_str(), d_unit.as_str()))
                }
                _ => Some(format!("{num}{unit}")),
            }
        })
        .collect()
}

fn extract_dosage_form_tag(text: &str) -> Option<&'static str> {
    let low = text.to_lowercase();
    if low.contains("서방") || low.contains("이알") || Regex::new(r"\b(?:er|sr|xr|cr)\b").ok()?.is_match(&low) {
        return Some("er_tab");
    }
    if low.contains("정") || low.contains("tab") {
        return Some("tab");
    }
    if low.contains("캡슐") || low.contains("캅셀") || low.contains("cap") {
        return Some("cap");
    }
    if low.contains("주사") || low.contains("inj") || low.ends_with('주') || low.contains("주 ") {
        return Some("inj");
    }
    if low.contains("시럽") || low.contains("현탁액") || low.contains("액") || low.contains("sol") {
        return Some("sol");
    }
    if low.contains("패치") || low.contains("패취") || low.contains("patch") {
        return Some("patch");
    }
    if low.contains("연고") || low.contains("크림") {
        return Some("oint");
    }
    None
}

fn extract_variant_tag(text: &str) -> Option<&'static str> {
    let low = text.to_lowercase();
    if low.contains("세미") || Regex::new(r"\bsemi\b").ok()?.is_match(&low) {
        return Some("semi");
    }
    if low.contains("주니어") || Regex::new(r"\bjr\b").ok()?.is_match(&low) {
        return Some("jr");
    }
    if low.contains("포르테") || Regex::new(r"\bforte\b").ok()?.is_match(&low) {
        return Some("forte");
    }
    if Regex::new(r"\bds\b").ok()?.is_match(&low) {
        return Some("ds");
    }
    None
}

fn extract_company_stem(text: &str) -> Option<String> {
    let prefixes = [
        "유한", "명문", "종근당", "한미", "대웅", "삼아", "녹십자", "보령", "일동", "동아",
        "제일", "화이자", "얀센", "노바티스", "사노피", "아스트라제네카", "로슈",
        "중외", "광동", "대원", "삼진", "동화", "부광", "환인", "명인", "현대",
    ];
    let clean = text.trim();
    for p in prefixes {
        if clean.contains(p) {
            return Some(p.to_string());
        }
    }
    let re = Regex::new(r"([가-힣A-Za-z]{2,8})(?:제약|약품|양행|바이오)").ok()?;
    re.captures(clean)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_lowercase())
}

fn item_field<'a>(item: &'a serde_json::Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| {
        item[*key]
            .as_str()
            .map(str::trim)
            .filter(|value| !value.is_empty())
    })
}

fn item_ingredient_names(item: &serde_json::Value) -> Vec<String> {
    let raw = item_field(
        item,
        &[
            "ITEM_INGR_NAME",
            "itemIngrName",
            "INGR_NAME",
            "ingrName",
            "ITEM_INGR_ENG_NAME",
            "mainIngr",
            "MATERIAL_NAME",
        ],
    )
    .unwrap_or("");
    let decoded = decode_html_entities(raw);
    decoded
        .split([',', '+', '/', '·', '&', ';'])
        .map(collapse_whitespace)
        .filter(|part| {
            part.chars().filter(|ch| ch.is_alphabetic()).count() >= 2
                && !matches!(part.to_lowercase().as_str(), "and" | "with")
        })
        .collect()
}

/// `100mg/5ml`처럼 농도·용량-부피로 표기된 단일 성분 함량 조각인지 판정한다.
fn is_strength_or_volume_part(part: &str) -> bool {
    static STRENGTH_PART_RE: OnceLock<Regex> = OnceLock::new();
    let re = STRENGTH_PART_RE.get_or_init(|| {
        Regex::new(r"^\s*\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|l|iu|%)\s*$").unwrap()
    });
    re.is_match(part)
}

fn is_ingredient_name_part(part: &str) -> bool {
    let trimmed = part.trim();
    if trimmed.is_empty() || is_strength_or_volume_part(trimmed) {
        return false;
    }
    if trimmed.contains("mg") || trimmed.contains("ml") {
        return false;
    }
    trimmed.chars().filter(|ch| ch.is_alphabetic()).count() >= 2
}

fn looks_like_combination(item: &serde_json::Value, decoded_name: &str) -> bool {
    if item_ingredient_names(item).len() >= 2 {
        return true;
    }
    // 한국어 단위(밀리그램·밀리리터 등)를 먼저 정규화해야 단일 주사제의
    // "100밀리그램/5밀리리터" 농도 표기를 복합제로 오분류하지 않는다.
    let name = normalize_ko_units_and_space(decoded_name);
    if name.contains("복합") {
        return true;
    }
    let separators = ['/', '+', '·'];
    let has_ingredient_separator = separators.iter().any(|sep| {
        name.split(*sep)
            .filter(|part| is_ingredient_name_part(part))
            .count()
            >= 2
    });
    has_ingredient_separator || extract_strength_tokens(decoded_name).len() >= 2
}

fn query_is_combination(query: &str) -> bool {
    let low = normalize_ko_units_and_space(query);
    if low.contains("복합") {
        return true;
    }
    let has_ingredient_separator = ['/', '+', '·'].iter().any(|sep| {
        low.split(*sep)
            .filter(|part| is_ingredient_name_part(part))
            .count()
            >= 2
    });
    has_ingredient_separator || extract_strength_tokens(query).len() >= 2
}

fn extract_mfds_item_snippet(item: &serde_json::Value, re_tags: &Regex) -> Option<String> {
    if let Some(nb) = item["NB_DOC_DATA"].as_str().or_else(|| item["nbDocData"].as_str()) {
        if let Some(snippet) = slice_adverse_reactions_from_doc(nb, 500) {
            return Some(snippet);
        }
    }
    if let Some(se) = item["seQesitm"].as_str().or_else(|| item["SE_QESITM"].as_str()) {
        let plain = strip_markup(se, re_tags);
        let normalized = collapse_whitespace(&decode_html_entities(&plain));
        if !normalized.is_empty() {
            return Some(normalized.chars().take(500).collect());
        }
    }
    None
}

/// 식약처 API 후보(최대 10건) 중 요청 제품명·함량·제형·제조사와 가장 일치하는 항목을 선택한다.
/// 단일제 질의에는 복합제보다 단일 성분 제품을, 함량이 명시되면 함량 일치 후보를 우선한다.
pub fn parse_data_go_kr_adverse_for(
    json: &serde_json::Value,
    query_drug: &str,
) -> Option<(String, Option<String>)> {
    let items = json["body"]["items"].as_array()?;
    let re_tags = Regex::new(r"<[^>]+>").unwrap();
    let decoded_query = decode_html_entities(query_drug);
    let q_clean = strip_korean_salts(&decoded_query).to_lowercase();
    let q_first = q_clean
        .split(|c: char| c.is_whitespace() || c == '(')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    let q_strength = extract_strength_token(&decoded_query);
    let q_strengths = extract_strength_tokens(&decoded_query);
    let q_form = extract_dosage_form_tag(&decoded_query);
    let q_variant = extract_variant_tag(&decoded_query);
    let q_company = extract_company_stem(&decoded_query);
    let q_combination = query_is_combination(&decoded_query);

    let mut best: Option<(i32, usize, String, Option<String>)> = None;

    for (idx, item) in items.iter().enumerate() {
        let Some(snippet) = extract_mfds_item_snippet(item, &re_tags) else {
            continue;
        };
        let item_name = item_field(item, &["ITEM_NAME", "itemName"]).map(decode_html_entities);
        let entp_name = item_field(item, &["ENTP_NAME", "entpName"]).map(decode_html_entities);
        let item_name = item_name.as_deref();
        let entp_name = entp_name.as_deref();

        let mut score: i32 = 0;
        let candidate_combination = looks_like_combination(item, item_name.unwrap_or(""));
        if let Some(name) = item_name {
            let low_name = name.to_lowercase();
            if !q_first.is_empty() {
                if low_name == q_first {
                    score += 50;
                } else if low_name.contains(&q_first) {
                    score += 35;
                }
            }
            if let Some(ref qs) = q_strength {
                match extract_strength_token(name) {
                    Some(ref cs) if cs == qs || q_strengths.iter().any(|value| value == cs) => score += 60,
                    Some(_) => score -= 40,
                    None => {}
                }
            }
            if let Some(qf) = q_form {
                match extract_dosage_form_tag(name) {
                    Some(cf) if cf == qf => score += 20,
                    Some(_) => score -= 12,
                    None => {}
                }
            }
            let c_variant = extract_variant_tag(name);
            match (q_variant, c_variant) {
                (Some(qv), Some(cv)) if qv == cv => score += 25,
                (Some(_), Some(_)) | (Some(_), None) | (None, Some(_)) => score -= 15,
                (None, None) => {}
            }
        }
        if let Some(ref qc) = q_company {
            let cand_corp_source = [entp_name, item_name]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(" ");
            match extract_company_stem(&cand_corp_source) {
                Some(ref cc) if cc == qc => score += 25,
                Some(_) => score -= 15,
                None => {}
            }
        }
        // 단일제 우선: 단일 성분 질의에 복합제 후보가 섞여도 단일제가 선택되게 한다.
        if q_combination {
            if candidate_combination {
                score += 20;
            } else {
                score -= 30;
            }
        } else if candidate_combination {
            score -= 80;
        } else {
            score += 20;
        }

        let label = match (item_name, entp_name) {
            (Some(name), Some(entp)) => Some(format!("{name} ({entp})")),
            (Some(name), None) => Some(name.to_string()),
            _ => None,
        };

        let replace = match best {
            None => true,
            Some((best_score, best_idx, _, _)) => score > best_score || (score == best_score && idx < best_idx),
        };
        if replace {
            best = Some((score, idx, snippet, label));
        }
    }

    best.map(|(_, _, snippet, label)| (snippet, label))
}

pub fn parse_data_go_kr_adverse(json: &serde_json::Value) -> Option<String> {
    parse_data_go_kr_adverse_for(json, "").map(|(snippet, _)| snippet)
}

#[cfg(test)]
mod tests {
    use super::{decode_html_entities, parse_data_go_kr_adverse_for};

    #[test]
    fn decodes_html_entities_in_mfds_snippets_and_labels() {
        assert_eq!(decode_html_entities("발진&nbsp;및&nbsp;가려움 &amp; 홍조"), "발진 및 가려움 & 홍조");
        assert_eq!(decode_html_entities("&#54620;&#xAE00;"), "한글");
        assert_eq!(decode_html_entities("합성&NBSP;약정 &#XAE00;"), "합성 약정 글");
        let json = serde_json::json!({
            "body": { "items": [{
                "ITEM_NAME": "합성약정&nbsp;500mg",
                "ENTP_NAME": "합성제약",
                "seQesitm": "발진&nbsp;및&nbsp;두드러기 &lt;경고&gt;"
            }]}
        });
        let (snippet, label) = parse_data_go_kr_adverse_for(&json, "합성약정 500mg").unwrap();
        assert_eq!(snippet, "발진 및 두드러기 <경고>");
        assert_eq!(label.as_deref(), Some("합성약정 500mg (합성제약)"));
    }

    #[test]
    fn extracts_adverse_reactions_from_cdata_xml_sections() {
        let json = serde_json::json!({
            "body": { "items": [{
                "ITEM_NAME": "합성약정&nbsp;5밀리그램(합성성분)",
                "ENTP_NAME": "합성제약",
                "NB_DOC_DATA": "<DOC title=\"사용상의주의사항\"><ARTICLE title=\"이상반응\"><PARAGRAPH><![CDATA[발진, 가려움이 나타날 수 있다.]]></PARAGRAPH><PARAGRAPH><![CDATA[드물게 과민반응]]></PARAGRAPH></ARTICLE></DOC>"
            }]}
        });
        let (snippet, label) = parse_data_go_kr_adverse_for(&json, "합성약정5밀리그램").unwrap();
        assert!(snippet.contains("발진, 가려움이 나타날 수 있다."));
        assert!(snippet.contains("드물게 과민반응"));
        assert_eq!(label.as_deref(), Some("합성약정 5밀리그램(합성성분) (합성제약)"));
    }

    #[test]
    fn prefers_single_ingredient_and_matching_strength_over_combination_candidate() {
        let json = serde_json::json!({
            "body": { "items": [
                {
                    "ITEM_NAME": "합성아세트아미노펜/합성트라마돌정 325mg/37.5mg",
                    "ITEM_INGR_NAME": "합성아세트아미노펜, 합성트라마돌",
                    "ENTP_NAME": "합성제약",
                    "seQesitm": "복합제 이상반응"
                },
                {
                    "ITEM_NAME": "합성아세트아미노펜정 500mg",
                    "ITEM_INGR_NAME": "합성아세트아미노펜",
                    "ENTP_NAME": "합성제약",
                    "seQesitm": "단일제 이상반응"
                }
            ]}
        });
        let (snippet, label) =
            parse_data_go_kr_adverse_for(&json, "합성아세트아미노펜 500mg").unwrap();
        assert!(snippet.contains("단일제"));
        assert_eq!(label.as_deref(), Some("합성아세트아미노펜정 500mg (합성제약)"));
    }

    #[test]
    fn single_injection_concentration_is_not_misclassified_as_combination() {
        let json = serde_json::json!({
            "body": { "items": [
                {
                    "ITEM_NAME": "합성A/합성B정 325mg/37.5mg",
                    "ITEM_INGR_NAME": "합성A, 합성B",
                    "ENTP_NAME": "합성제약",
                    "seQesitm": "복합제 이상반응"
                },
                {
                    "ITEM_NAME": "합성주사제 100밀리그램/5밀리리터",
                    "ITEM_INGR_NAME": "합성성분",
                    "ENTP_NAME": "합성제약",
                    "seQesitm": "단일제 주사 이상반응"
                }
            ]}
        });
        for query in ["합성주사제 100mg/5mL", "합성주사제 100밀리그램/5밀리리터", "100mg/5mL"] {
            let (snippet, label) = parse_data_go_kr_adverse_for(&json, query).unwrap();
            assert!(snippet.contains("단일제 주사"), "query={query}");
            assert_eq!(
                label.as_deref(),
                Some("합성주사제 100밀리그램/5밀리리터 (합성제약)"),
                "query={query}"
            );
        }
        let (combo_snippet, combo_label) =
            parse_data_go_kr_adverse_for(&json, "합성A/합성B정 325mg/37.5mg").unwrap();
        assert!(combo_snippet.contains("복합제"));
        assert_eq!(combo_label.as_deref(), Some("합성A/합성B정 325mg/37.5mg (합성제약)"));
    }
}
