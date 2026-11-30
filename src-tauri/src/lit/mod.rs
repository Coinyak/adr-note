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

pub fn parse_data_go_kr_adverse(json: &serde_json::Value) -> Option<String> {
    let items = json["body"]["items"].as_array()?;
    let first = items.first()?;
    if let Some(nb) = first["NB_DOC_DATA"].as_str() {
        if let Some(snippet) = slice_adverse_reactions_from_doc(nb, 500) {
            return Some(snippet);
        }
    }
    if let Some(se) = first["seQesitm"].as_str() {
        let re_tags = Regex::new(r"<[^>]+>").unwrap();
        let plain = re_tags.replace_all(se, " ");
        let normalized = plain.split_whitespace().collect::<Vec<_>>().join(" ");
        if !normalized.is_empty() {
            return Some(normalized.chars().take(500).collect());
        }
    }
    None
}

/// OpenFDA 라벨 문단들 가운데 반응 힌트(이상반응명)와 가장 관련 높은 문단을 고른다.
/// 힌트가 없거나 모두 0점이면 첫 문단을 반환한다.
pub fn select_reaction_paragraph(label: &serde_json::Value, reaction_hint: Option<&str>) -> Option<String> {
    let mut candidates: Vec<&str> = Vec::new();
    for key in ["adverse_reactions", "warnings_and_cautions", "boxed_warning"] {
        if let Some(arr) = label[key].as_array() {
            for part in arr.iter().filter_map(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
                candidates.push(part);
            }
        }
    }
    let first = *candidates.first()?;
    let hint_raw = reaction_hint.unwrap_or("").to_lowercase();
    let hint_tokens: Vec<String> = hint_raw
        .split(|c: char| !c.is_alphanumeric())
        .map(|t| t.trim().to_string())
        .filter(|t| t.len() >= 2)
        .collect();
    if hint_tokens.is_empty() {
        return Some(first.to_string());
    }
    let mut best: Option<(usize, &str)> = None;
    for part in &candidates {
        let low = part.to_lowercase();
        let score = hint_tokens.iter().filter(|t| low.contains(t.as_str())).count();
        if score > 0 && best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, part));
        }
    }
    let chosen = best.map(|(_, p)| p).unwrap_or(first);
    let clean: String = chosen.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = clean.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn encode_data_go_kr_service_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.contains('%') && !trimmed.chars().any(|c| c.is_whitespace() || matches!(c, '&' | '?' | '#')) {
        trimmed.to_string()
    } else {
        urlencoding::encode(trimmed).into_owned()
    }
}

pub async fn fetch_live_literature(
    drug_name: &str,
    generic_en: Option<&str>,
    partner: Option<&str>,
    reaction_hint: Option<&str>,
    report: impl Fn(String),
) -> Vec<LiteratureItem> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .user_agent("ADR-Note/0.1")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let kpic = kpic_direct_url(drug_name);

    // 1. 식약처 공공데이터포털 API (허가상세 → e약은요) — 키 등록 시
    let mfds = async {
        let Ok(Some(data_key)) = crate::llm::load_secret("data_go_kr_api_key") else {
            return None;
        };
        let svc_key = encode_data_go_kr_service_key(&data_key);
        let clean_name = strip_korean_salts(drug_name);
        let q = clean_name.split_whitespace().next().unwrap_or(drug_name).trim();
        let perm_url = format!(
            "https://apis.data.go.kr/1471000/DrugPrdtPrmsnInfoService06/getDrugPrdtPrmsnDtlInq05?serviceKey={svc_key}&item_name={}&type=json&numOfRows=1",
            urlencoding::encode(q)
        );
        let mut found_mfds: Option<String> = None;
        report(format!("식약처 허가정보 조회 · {q}"));
        if let Ok(resp) = client.get(&perm_url).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    found_mfds = parse_data_go_kr_adverse(&json);
                }
            }
        }
        if found_mfds.is_none() {
            let easy_url = format!(
                "https://apis.data.go.kr/1471000/DrbEasyDrugInfoService/getDrbEasyDrugList?serviceKey={svc_key}&itemName={}&type=json&numOfRows=1",
                urlencoding::encode(q)
            );
            report(format!("식약처 e약은요 조회 · {q}"));
            if let Ok(resp) = client.get(&easy_url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        found_mfds = parse_data_go_kr_adverse(&json);
                    }
                }
            }
        }
        found_mfds.map(|snippet| LiteratureItem {
            drug: drug_name.to_string(),
            role: "1순위 · 식약처 공공데이터 API".into(),
            status: "실시간 확인됨 ✓".into(),
            quote: snippet,
            source_label: "의약품안전나라 (식약처 API) ↗".into(),
            url: format!("https://nedrug.mfds.go.kr/searchDrug?itemName={}", urlencoding::encode(q)),
        })
    };

    let domestic_label = async {
        if let Some(query) = kpic.strip_prefix("https://nedrug.mfds.go.kr/searchDrug?itemName=") {
            let query = urlencoding::decode(query).unwrap_or(query.into());
            report(format!("의약품안전나라 검색 · {query}"));
        } else {
            report(format!("약학정보원 조회 · {drug_name} · {kpic}"));
        }
        let response = client.get(&kpic).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let body = response.text().await.ok()?;
        Some(build_kpic_item_from_body(drug_name, &kpic, &body))
    };

    let ingredient = Regex::new(r"(?i)^\s*([a-z]+(?:[ -][a-z]+)*)(?:\s*[0-9(]|\s*$)").unwrap();
    let extract = |raw: &str| ingredient.captures(raw).map(|m| m[1].trim().to_lowercase());
    let english_name = generic_en.and_then(extract);
    let fda = async {
        let en = english_name.as_deref()?;
        let fda_key_param = crate::llm::load_secret("openfda_api_key")
            .ok()
            .flatten()
            .map(|k| format!("&api_key={}", urlencoding::encode(k.trim())))
            .unwrap_or_default();
        let query_url = format!(
            "https://api.fda.gov/drug/label.json?search=openfda.generic_name:%22{}%22&limit=1{}",
            urlencoding::encode(en),
            fda_key_param
        );
        report(format!("OpenFDA 성분 라벨 조회 · {en}"));
        if let Ok(resp) = client.get(&query_url).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let label = &json["results"][0];
                    let matches = label["openfda"]["generic_name"].as_array().is_some_and(|names| names.iter().filter_map(|n| n.as_str()).any(|name| {
                        name.eq_ignore_ascii_case(en) || [" sodium", " hydrochloride", " hemihydrate"].iter().any(|salt| name.eq_ignore_ascii_case(&format!("{en}{salt}")))
                    }));
                    if matches && label["id"].is_string() {
                        if let Some(paragraph) = select_reaction_paragraph(label, reaction_hint) {
                            let clean: String = paragraph.chars().take(420).collect();
                            return Some(LiteratureItem {
                                drug: format!("{} (OpenFDA)", en),
                                role: "2순위 · FDA 라벨".into(),
                                status: "외부 공신력 문헌 ✓".into(),
                                quote: format!("“{}”", clean),
                                source_label: format!("OpenFDA ({}) ↗", en),
                                url: format!("https://api.fda.gov/drug/label.json?search=id:%22{}%22", urlencoding::encode(label["id"].as_str().unwrap_or_default())),
                            });
                        }
                    }
                }
            }
        }
        None
    };

    let pubmed = async {
        let en = english_name.as_deref()?;
        let ncbi_key_param = crate::llm::load_secret("ncbi_pubmed_api_key")
            .ok()
            .flatten()
            .map(|k| format!("&api_key={}", urlencoding::encode(k.trim())))
            .unwrap_or_default();
        let term = match partner.and_then(extract) {
            Some(other) => format!("({en}[Title/Abstract]) AND ({other}[Title/Abstract]) AND interaction"),
            None => format!("({en}[Title/Abstract]) AND adverse reaction"),
        };
        let esearch_url = format!(
            "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term={}&retmax=2&retmode=json{}",
            urlencoding::encode(&term),
            ncbi_key_param
        );
        report(format!("PubMed 검색 · {term}"));
        if let Ok(resp) = client.get(&esearch_url).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    if let Some(pmid) = json["esearchresult"]["idlist"]
                        .as_array()
                        .and_then(|arr| arr.first())
                        .and_then(|v| v.as_str())
                        .filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()))
                    {
                        let esum_url = format!(
                            "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id={}&retmode=json{}",
                            pmid,
                            ncbi_key_param
                        );
                        report(format!("PubMed 문헌 정보 조회 · PMID {pmid}"));
                        if let Ok(response) = client.get(&esum_url).send().await {
                            if let Ok(summary) = response.json::<serde_json::Value>().await {
                                if let Some(title) = summary["result"][pmid]["title"].as_str() {
                                    return Some(LiteratureItem {
                                        drug: format!("{en} (PubMed)"),
                                        role: "3순위 · PubMed (NCBI)".into(),
                                        status: "학술 문헌".into(),
                                        quote: title.to_owned(),
                                        source_label: format!("PubMed {pmid} ↗"),
                                        url: format!("https://pubmed.ncbi.nlm.nih.gov/{pmid}/"),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
        None
    };

    // Independent sources run together, while results keep their original priority.
    let (mfds, domestic_label, fda, pubmed) = tokio::join!(mfds, domestic_label, fda, pubmed);
    let mut out: Vec<_> = [mfds, domestic_label, fda, pubmed].into_iter().flatten().collect();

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

    #[test]
    fn parses_data_go_kr_permission_and_easy_drug_responses() {
        let perm = serde_json::json!({
            "body": {
                "items": [{
                    "NB_DOC_DATA": "<ARTICLE title='이상반응'><P>발진·소양감이 나타날 수 있음.</P></ARTICLE>"
                }]
            }
        });
        assert_eq!(
            parse_data_go_kr_adverse(&perm).as_deref(),
            Some("발진·소양감이 나타날 수 있음.")
        );

        let easy = serde_json::json!({
            "body": {
                "items": [{
                    "seQesitm": "<p>구역, 구토, <b>발열</b> 등이 나타날 수 있습니다.</p>"
                }]
            }
        });
        assert_eq!(
            parse_data_go_kr_adverse(&easy).as_deref(),
            Some("구역, 구토, 발열 등이 나타날 수 있습니다.")
        );
    }

    #[test]
    fn picks_reaction_matching_openfda_paragraph_over_generic_intro() {
        let label = serde_json::json!({
            "adverse_reactions": [
                "Adverse reactions in clinical trials were generally well tolerated.",
                "Hypersensitivity reactions including rash, pruritus and anaphylaxis have been reported."
            ],
            "warnings_and_cautions": [
                "Serious and occasionally fatal hypersensitivity (anaphylactic) reactions can occur."
            ]
        });
        let picked = select_reaction_paragraph(&label, Some("즉시형 과민반응 hypersensitivity")).unwrap();
        assert!(picked.to_lowercase().contains("hypersensitivity"));
        assert!(!picked.contains("generally well tolerated"));

        // 힌트가 없으면 첫 문단으로 돌아간다.
        let fallback = select_reaction_paragraph(&label, None).unwrap();
        assert!(fallback.contains("generally well tolerated"));

        // 힌트가 있어도 모두 0점이면 첫 문단을 유지한다.
        let no_hit = select_reaction_paragraph(&label, Some("설사")).unwrap();
        assert!(no_hit.contains("generally well tolerated"));
    }
}
