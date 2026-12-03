use super::{
    build_kpic_item_from_body, build_pubmed_queries, encode_data_go_kr_service_key,
    is_link_only_placeholder, kpic_direct_url, openfda_generic_matches_ingredient,
    parse_data_go_kr_adverse_for, parse_pubmed_summaries, resolve_english_generic,
    resolve_english_ingredients, select_reaction_paragraph, strip_korean_salts, LiteratureItem,
};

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
            "https://apis.data.go.kr/1471000/DrugPrdtPrmsnInfoService06/getDrugPrdtPrmsnDtlInq05?serviceKey={svc_key}&item_name={}&type=json&numOfRows=10",
            urlencoding::encode(q)
        );
        let mut found_mfds: Option<(String, Option<String>)> = None;
        report(format!("식약처 허가정보 조회 · {q}"));
        if let Ok(resp) = client.get(&perm_url).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    found_mfds = parse_data_go_kr_adverse_for(&json, drug_name);
                }
            }
        }
        if found_mfds.is_none() {
            let easy_url = format!(
                "https://apis.data.go.kr/1471000/DrbEasyDrugInfoService/getDrbEasyDrugList?serviceKey={svc_key}&itemName={}&type=json&numOfRows=10",
                urlencoding::encode(q)
            );
            report(format!("식약처 e약은요 조회 · {q}"));
            if let Ok(resp) = client.get(&easy_url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        found_mfds = parse_data_go_kr_adverse_for(&json, drug_name);
                    }
                }
            }
        }
        found_mfds.map(|(snippet, matched_label)| {
            let (drug, source_label) = match matched_label {
                Some(label) => (label.clone(), format!("의약품안전나라 · {label} ↗")),
                None => (drug_name.to_string(), "의약품안전나라 (식약처 API) ↗".into()),
            };
            LiteratureItem {
                drug,
                role: "1순위 · 식약처 공공데이터 API".into(),
                status: "실시간 확인됨 ✓".into(),
                quote: snippet,
                source_label,
                url: format!("https://nedrug.mfds.go.kr/searchDrug?itemName={}", urlencoding::encode(q)),
            }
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

    let english_ingredients = resolve_english_ingredients(drug_name, generic_en);
    let english_name = english_ingredients.first().cloned();
    let partner_en = partner.and_then(|p| resolve_english_generic(p, None));
    let fda = async {
        if english_ingredients.is_empty() {
            return None;
        }
        let fda_key_param = crate::llm::load_secret("openfda_api_key")
            .ok()
            .flatten()
            .map(|k| format!("&api_key={}", urlencoding::encode(k.trim())))
            .unwrap_or_default();
        for en in &english_ingredients {
            let query_url = format!(
                "https://api.fda.gov/drug/label.json?search=openfda.generic_name:%22{}%22&limit=3{}",
                urlencoding::encode(en),
                fda_key_param
            );
            report(format!("OpenFDA 성분 라벨 조회 · {en}"));
            if let Ok(resp) = client.get(&query_url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        if let Some(results) = json["results"].as_array() {
                            for label in results {
                                if openfda_generic_matches_ingredient(label, en) && label["id"].is_string() {
                                    if let Some(paragraph) = select_reaction_paragraph(label, reaction_hint) {
                                        let clean: String = paragraph.chars().take(420).collect();
                                        return Some(LiteratureItem {
                                            drug: format!("{en} (OpenFDA)"),
                                            role: "2순위 · FDA 라벨".into(),
                                            status: "외부 공신력 문헌 ✓".into(),
                                            quote: format!("“{clean}”"),
                                            source_label: format!("OpenFDA ({en}) ↗"),
                                            url: format!(
                                                "https://api.fda.gov/drug/label.json?search=id:%22{}%22",
                                                urlencoding::encode(label["id"].as_str().unwrap_or_default())
                                            ),
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        None
    };

    let pubmed = async {
        let Some(en) = english_name.as_deref() else {
            return Vec::new();
        };
        let ncbi_key_param = crate::llm::load_secret("ncbi_pubmed_api_key")
            .ok()
            .flatten()
            .map(|k| format!("&api_key={}", urlencoding::encode(k.trim())))
            .unwrap_or_default();
        let queries = build_pubmed_queries(en, partner_en.as_deref(), reaction_hint);
        let mut pmids: Vec<String> = Vec::new();
        for term in queries {
            let esearch_url = format!(
                "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term={}&retmax=3&retmode=json{}",
                urlencoding::encode(&term),
                ncbi_key_param
            );
            report(format!("PubMed 검색 · {term}"));
            if let Ok(resp) = client.get(&esearch_url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        pmids = json["esearchresult"]["idlist"]
                            .as_array()
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|v| v.as_str())
                                    .filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()))
                                    .map(str::to_string)
                                    .collect::<Vec<_>>()
                            })
                            .unwrap_or_default();
                        if !pmids.is_empty() {
                            break;
                        }
                    }
                }
            }
        }
        if pmids.is_empty() {
            return Vec::new();
        }
        let ids_joined = pmids.join(",");
        let esum_url = format!(
            "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id={ids_joined}&retmode=json{ncbi_key_param}"
        );
        report(format!("PubMed 문헌 정보 조회 · PMID {ids_joined}"));
        if let Ok(response) = client.get(&esum_url).send().await {
            if response.status().is_success() {
                if let Ok(summary) = response.json::<serde_json::Value>().await {
                    return parse_pubmed_summaries(en, &pmids, &summary);
                }
            }
        }
        Vec::new()
    };

    // Independent sources run together, while results keep their original priority.
    let (mfds, domestic_label, fda, pubmed_items) = tokio::join!(mfds, domestic_label, fda, pubmed);
    let verified_domestic = domestic_label.filter(|item| !is_link_only_placeholder(item));
    let mut out: Vec<_> = [mfds, verified_domestic, fda].into_iter().flatten().collect();
    out.extend(pubmed_items);

    if out.is_empty() {
        out.push(LiteratureItem {
            drug: drug_name.to_string(),
            role: "1순위 · 약학정보원 / 식약처".into(),
            status: "허가사항 직접 확인".into(),
            quote: "자동 본문 추출을 지원하지 않는 품목입니다. 아래 공식 링크에서 허가사항 이상반응 원문을 확인하세요.".into(),
            source_label: format!("{drug_name} ↗"),
            url: kpic,
        });
    }
    out
}
