use regex::Regex;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiteratureItem {
    pub drug: String,
    pub role: String,
    pub status: String,
    pub quote: String,
    pub source_label: String,
    pub url: String,
}

const KPIC_MAP: &[(&[&str], &str)] = &[
    (&["다잘렉스", "daratumumab", "darzalex"], "https://www.health.kr/drug/2017110300001"),
    (&["벨케이드", "bortezomib", "velcade"], "https://www.health.kr/drug/A11AOOOOO5111"),
    (&["덱사메타손", "dexamethasone"], "https://www.health.kr/drug-info/ingredient/I000829"),
    (&["노바스크", "암로디핀", "amlodipine"], "https://www.health.kr/drug/A11ABBBBB0949"),
    (&["피라진아미드", "pyrazinamide"], "https://www.health.kr/drug/A11A0450A0294"),
    (&["리팜핀", "리팜피신", "rifampin", "rifampicin"], "https://www.health.kr/drug/A11A0450A0276"),
    (&["마이암부톨", "에탐부톨", "ethambutol"], "https://www.health.kr/drug/A11A0450A0151"),
    (&["페치딘", "페티딘", "pethidine", "meperidine"], "https://www.health.kr/drug/A11ADDDDD0156"),
    (&["나로핀", "로피바카인", "ropivacaine", "naropin"], "https://www.health.kr/drug/A11ACCCCC0543"),
];

pub fn kpic_direct_url(query: &str) -> String {
    let stripped = strip_korean_salts(query);
    let low = stripped.to_lowercase();
    for (keys, url) in KPIC_MAP {
        if keys.iter().any(|k| low.contains(k)) {
            return (*url).to_string();
        }
    }
    let clean = Regex::new(r"\(.*?\)")
        .unwrap()
        .replace_all(&stripped, "")
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_string();
    if clean.is_empty() {
        "https://www.health.kr/drug-info/ingredient".to_string()
    } else {
        format!("https://nedrug.mfds.go.kr/searchDrug?itemName={}", urlencoding::encode(&clean))
    }
}

pub fn strip_korean_salts(name: &str) -> String {
    let re = Regex::new(r"(염산염|황산염|베실산염|말레산염|나트륨|칼륨|수화물|일수화물|이수화물|무수물)").unwrap();
    let stripped = re.replace_all(name, " ");
    stripped.split_whitespace().collect::<Vec<_>>().join(" ")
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
    let plain = re_tags.replace_all(&raw_section, " ");
    let normalized = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        return None;
    }
    Some(normalized.chars().take(max_chars).collect())
}

pub fn build_kpic_item_from_body(drug_name: &str, url: &str, body: &str) -> LiteratureItem {
    let is_search_fallback = url.contains("nedrug.mfds.go.kr/searchDrug");
    if !is_search_fallback {
        if let Some(snippet) = slice_adverse_reactions_from_doc(body, 500) {
            return LiteratureItem {
                drug: drug_name.to_string(),
                role: "1순위 · 약학정보원 / 식약처".into(),
                status: "실시간 확인됨 ✓".into(),
                quote: snippet,
                source_label: format!("{drug_name} 상세 ↗"),
                url: url.to_string(),
            };
        }
    }
    LiteratureItem {
        drug: drug_name.to_string(),
        role: "1순위 · 약학정보원 / 식약처".into(),
        status: "직접 링크 연결됨 (본문 미추출)".into(),
        quote: "공식 상세·검색 페이지가 연결되었습니다. 최신 허가사항 원문에서 이상반응 항목을 직접 확인하세요.".into(),
        source_label: format!("{drug_name} 상세 ↗"),
        url: url.to_string(),
    }
}

pub async fn fetch_live_literature(drug_name: &str, generic_en: Option<&str>) -> Vec<LiteratureItem> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .user_agent("ADR-Note/0.1")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let mut out = Vec::new();
    let kpic = kpic_direct_url(drug_name);

    if let Ok(resp) = client.get(&kpic).send().await {
        if resp.status().is_success() {
            if let Ok(body) = resp.text().await {
                out.push(build_kpic_item_from_body(drug_name, &kpic, &body));
            }
        }
    }

    if let Some(en) = generic_en.filter(|s| !s.trim().is_empty()) {
        let query_url = format!(
            "https://api.fda.gov/drug/label.json?search=openfda.generic_name:{}&limit=1",
            urlencoding::encode(en.trim())
        );
        if let Ok(resp) = client.get(&query_url).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    if let Some(ar_arr) = json["results"][0]["adverse_reactions"].as_array() {
                        if let Some(first) = ar_arr.first().and_then(|v| v.as_str()) {
                            let clean: String = first.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(420).collect();
                            out.push(LiteratureItem {
                                drug: format!("{} (OpenFDA)", en),
                                role: "2순위 · FDA 라벨".into(),
                                status: "외부 공신력 문헌 ✓".into(),
                                quote: format!("“{}”", clean),
                                source_label: format!("FDA DailyMed ({}) ↗", en),
                                url: format!("https://dailymed.nlm.nih.gov/dailymed/search.cfm?query={}", urlencoding::encode(en)),
                            });
                        }
                    }
                }
            }
        }
    }

    if out.is_empty() {
        out.push(LiteratureItem {
            drug: drug_name.to_string(),
            role: "1순위 · 약학정보원 / 식약처".into(),
            status: "직접 링크 연결됨".into(),
            quote: "약학정보원 또는 의약품안전나라 공식 상세 페이지에서 최신 허가사항 이상반응 원문을 확인하세요.".into(),
            source_label: format!("{} ↗", drug_name),
            url: kpic,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_direct_health_kr_urls_and_strips_salts() {
        assert_eq!(kpic_direct_url("다잘렉스주"), "https://www.health.kr/drug/2017110300001");
        assert_eq!(kpic_direct_url("노바스크정 5mg"), "https://www.health.kr/drug/A11ABBBBB0949");
        assert!(kpic_direct_url("이소니아지드").starts_with("https://nedrug.mfds.go.kr/searchDrug?itemName="));
        assert!(kpic_direct_url("신규약물테스트").starts_with("https://nedrug.mfds.go.kr/searchDrug?itemName="));
        assert_eq!(strip_korean_salts("페티딘염산염 수화물"), "페티딘");
    }

    #[test]
    fn does_not_mark_navigation_fallback_as_verified_live_evidence() {
        let item = build_kpic_item_from_body("이소니아지드", "https://nedrug.mfds.go.kr/searchDrug?itemName=이소니아지드", "<html>이상반응 검색 결과</html>");
        assert!(!item.status.contains("실시간 확인됨"));
        let empty = build_kpic_item_from_body("다잘렉스주", "https://www.health.kr/drug/2017110300001", "<html><body>안내</body></html>");
        assert!(!empty.status.contains("실시간 확인됨"));
    }

    #[test]
    fn extracts_and_bounds_adverse_reaction_section() {
        let doc = "<DOC><SECTION title='효능효과'><P>치료</P></SECTION><SECTION title='사용상의 주의사항'><ARTICLE title='이상반응'><P>첫번째 주입 시 37%에서 발열 및 오한 발생.</P></ARTICLE></SECTION></DOC>";
        let excerpt = slice_adverse_reactions_from_doc(doc, 1500).unwrap();
        assert!(excerpt.contains("37%"));
        assert!(!excerpt.contains("<ARTICLE"));
    }
}
