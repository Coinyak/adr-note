use serde::{Deserialize, Serialize};
use super::{
    build_kpic_item_from_body, build_pubmed_queries, drug_dict, encode_data_go_kr_service_key,
    is_link_only_placeholder, kpic_direct_url, openfda_brand_matches,
    openfda_generic_matches_ingredient, parse_dailymed_spl_summary, parse_data_go_kr_adverse_for,
    parse_mfds_dur_items, parse_pubmed_summaries, parse_rxnorm_ingredients, parse_rxnorm_rxcui,
    resolve_english_generic, resolve_english_ingredients, select_reaction_paragraph,
    strip_korean_salts, LiteratureItem, DRUG_NOISE_TOKENS,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MfdsApiCheckItem {
    pub id: String,
    pub label: String,
    pub service: String,
    pub ok: bool,
    pub status: String,
    pub detail: String,
}

/// 식약처 API 점검 응답(HTTP 상태 코드와 본문)을 사용자 표시용 상태로 분류한다.
pub fn classify_mfds_probe_response(status_code: Option<u16>, body: &str) -> (bool, String, String) {
    let Some(code) = status_code else {
        return (
            false,
            "연결 실패".into(),
            "네트워크 또는 공공데이터포털 응답을 확인하지 못했습니다.".into(),
        );
    };
    if body.contains("SERVICE_KEY_IS_NOT_REGISTERED_ERROR") {
        return (
            false,
            "반영 대기 · 미등록".into(),
            "인증키 반영 대기 중이거나 미등록 키입니다.".into(),
        );
    }
    if body.contains("LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR") {
        return (
            false,
            "일일 호출 한도 초과".into(),
            "오늘의 호출 한도를 모두 사용했습니다. 포털에서 한도를 확인하거나 내일 다시 점검하세요.".into(),
        );
    }
    if code == 200 {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(body) {
            match json["header"]["resultCode"].as_str() {
                Some("00") => return (true, "정상 확인됨 ✓".into(), "정상 응답 확인".into()),
                Some("03") => {
                    return (
                        true,
                        "정상 연결 · 결과 없음".into(),
                        "인증키는 정상이며 해당 검색어의 결과가 없습니다.".into(),
                    )
                }
                _ => {}
            }
        }
    }
    if matches!(code, 400 | 401 | 403)
        || body.contains("NO_OPENAPI_SERVICE_ERROR")
        || body.contains("APPLICATION_ERROR")
    {
        return (
            false,
            "미신청 · 권한 없음".into(),
            "포털에서 해당 API 활용신청 상태를 확인하세요.".into(),
        );
    }
    (
        false,
        "응답 오류".into(),
        "포털 응답 형식을 확인하지 못했습니다.".into(),
    )
}

async fn probe_mfds_url(client: &reqwest::Client, url: &str) -> (bool, String, String) {
    match client.get(url).send().await {
        Ok(resp) => {
            let code = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            classify_mfds_probe_response(Some(code), &body)
        }
        Err(_) => classify_mfds_probe_response(None, ""),
    }
}

/// 저장된 data.go.kr 인증키로 식약처 3종 API(허가정보 v08 · e약은요 · DUR)의 실제 응답 상태를 점검한다.
pub async fn check_mfds_apis() -> Vec<MfdsApiCheckItem> {
    let Ok(Some(data_key)) = crate::llm::load_secret("data_go_kr_api_key") else {
        return vec![
            MfdsApiCheckItem {
                id: "perm_v08".into(),
                label: "의약품 제품 허가정보 (v08)".into(),
                service: "DrugPrdtPrmsnInfoService08".into(),
                ok: false,
                status: "키 미입력".into(),
                detail: "공공데이터포털 인증키를 먼저 저장하세요.".into(),
            },
            MfdsApiCheckItem {
                id: "easy_drug".into(),
                label: "의약품개요정보 (e약은요)".into(),
                service: "DrbEasyDrugInfoService".into(),
                ok: false,
                status: "키 미입력".into(),
                detail: "공공데이터포털 인증키를 먼저 저장하세요.".into(),
            },
            MfdsApiCheckItem {
                id: "dur".into(),
                label: "DUR 품목정보 (병용·노인·용량주의)".into(),
                service: "DURPrdlstInfoService03".into(),
                ok: false,
                status: "키 미입력".into(),
                detail: "공공데이터포털 인증키를 먼저 저장하세요.".into(),
            },
        ];
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .user_agent("ADR-Note/0.1")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let svc_key = encode_data_go_kr_service_key(&data_key);

    let perm_v08_url = format!(
        "https://apis.data.go.kr/1471000/DrugPrdtPrmsnInfoService08/getDrugPrdtPrmsnDtlInq08?serviceKey={svc_key}&item_name=%ED%81%AC%EB%A0%88%EC%8A%A4%ED%86%A0&type=json&numOfRows=1"
    );
    let perm_v06_url = format!(
        "https://apis.data.go.kr/1471000/DrugPrdtPrmsnInfoService06/getDrugPrdtPrmsnDtlInq05?serviceKey={svc_key}&item_name=%ED%81%AC%EB%A0%88%EC%8A%A4%ED%86%A0&type=json&numOfRows=1"
    );
    let easy_url = format!(
        "https://apis.data.go.kr/1471000/DrbEasyDrugInfoService/getDrbEasyDrugList?serviceKey={svc_key}&itemName=%ED%83%80%EC%9D%B4%EB%A0%88%EB%86%80&type=json&numOfRows=1"
    );
    let dur_url = format!(
        "https://apis.data.go.kr/1471000/DURPrdlstInfoService03/getOdsnAtentInfoList03?serviceKey={svc_key}&itemName=%EC%A1%B8%ED%94%BC%EB%8E%80&type=json&numOfRows=1"
    );

    let perm_fut = async {
        let res = probe_mfds_url(&client, &perm_v08_url).await;
        if res.0 {
            return res;
        }
        let v06_res = probe_mfds_url(&client, &perm_v06_url).await;
        if v06_res.0 {
            return (
                true,
                "구버전(v06) 연결됨".into(),
                "v06 엔드포인트 응답 확인 (포털 v08 신청 권장)".into(),
            );
        }
        res
    };

    let (perm_res, easy_res, dur_res) = tokio::join!(
        perm_fut,
        probe_mfds_url(&client, &easy_url),
        probe_mfds_url(&client, &dur_url)
    );

    vec![
        MfdsApiCheckItem {
            id: "perm_v08".into(),
            label: "의약품 제품 허가정보 (v08)".into(),
            service: "DrugPrdtPrmsnInfoService08".into(),
            ok: perm_res.0,
            status: perm_res.1,
            detail: perm_res.2,
        },
        MfdsApiCheckItem {
            id: "easy_drug".into(),
            label: "의약품개요정보 (e약은요)".into(),
            service: "DrbEasyDrugInfoService".into(),
            ok: easy_res.0,
            status: easy_res.1,
            detail: easy_res.2,
        },
        MfdsApiCheckItem {
            id: "dur".into(),
            label: "DUR 품목정보 (병용·노인·용량주의)".into(),
            service: "DURPrdlstInfoService03".into(),
            ok: dur_res.0,
            status: dur_res.1,
            detail: dur_res.2,
        },
    ]
}

/// 식약처 제품 허가 상세 API URL을 최신 버전(`08`) 우선, 구버전(`06`) 폴백 순으로 생성한다.
pub fn mfds_permission_detail_urls(svc_key: &str, encoded_query: &str) -> [String; 2] {
    [
        format!(
            "https://apis.data.go.kr/1471000/DrugPrdtPrmsnInfoService08/getDrugPrdtPrmsnDtlInq08?serviceKey={svc_key}&item_name={encoded_query}&type=json&numOfRows=10"
        ),
        format!(
            "https://apis.data.go.kr/1471000/DrugPrdtPrmsnInfoService06/getDrugPrdtPrmsnDtlInq05?serviceKey={svc_key}&item_name={encoded_query}&type=json&numOfRows=10"
        ),
    ]
}

/// 식약처 DUR 품목정보 조회 URL을 생성한다. 병용금기는 성분당 여러 조합이 반환되므로 넉넉히 받는다.
pub fn mfds_dur_url(operation: &str, svc_key: &str, encoded_query: &str) -> String {
    format!(
        "https://apis.data.go.kr/1471000/DURPrdlstInfoService03/{operation}?serviceKey={svc_key}&itemName={encoded_query}&type=json&numOfRows=100"
    )
}

fn has_hangul(text: &str) -> bool {
    text.chars().any(|c| ('\u{AC00}'..='\u{D7A3}').contains(&c))
}

fn resolve_mfds_korean_query(drug_name: &str) -> String {
    let clean_name = strip_korean_salts(drug_name);
    let first_tok = clean_name
        .split_whitespace()
        .next()
        .unwrap_or(drug_name)
        .trim();
    if !has_hangul(drug_name) {
        if let Some(entry) = drug_dict::lookup_local_drug(drug_name) {
            return entry.ko_name;
        }
    }
    first_tok.to_string()
}

fn clean_ascii_brand_candidate(drug_name: &str) -> Option<String> {
    let outside = drug_name.split('(').next().unwrap_or(drug_name);
    let mut words: Vec<String> = Vec::new();
    for raw in outside.split(|c: char| !c.is_ascii_alphanumeric() && c != '-') {
        let low = raw.trim_matches('-').to_ascii_lowercase();
        if low.len() >= 3
            && !low.chars().any(|c| c.is_ascii_digit())
            && !DRUG_NOISE_TOKENS.contains(&low.as_str())
        {
            words.push(low);
            break;
        }
    }
    words.into_iter().next()
}

async fn rxnorm_resolve_ingredients(
    client: &reqwest::Client,
    term: &str,
    report: &impl Fn(String),
) -> Vec<String> {
    let approx_url = format!(
        "https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term={}&maxEntries=1",
        urlencoding::encode(term)
    );
    report(format!("RxNorm 성분 정규화 · {term}"));
    let Ok(resp) = client
        .get(&approx_url)
        .timeout(std::time::Duration::from_secs(4))
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return Vec::new();
    };
    let Some(rxcui) = parse_rxnorm_rxcui(&json) else {
        return Vec::new();
    };
    let rel_url = format!("https://rxnav.nlm.nih.gov/REST/rxcui/{rxcui}/related.json?tty=IN+MIN");
    let Ok(rel_resp) = client
        .get(&rel_url)
        .timeout(std::time::Duration::from_secs(4))
        .send()
        .await
    else {
        return Vec::new();
    };
    if !rel_resp.status().is_success() {
        return Vec::new();
    }
    let Ok(rel_json) = rel_resp.json::<serde_json::Value>().await else {
        return Vec::new();
    };
    parse_rxnorm_ingredients(&rel_json)
}

/// OpenFDA returns a single label unless a page size is requested. Several labels
/// can match one ingredient and only a later one may contain a parsed reaction
/// paragraph, so always request a small page explicitly.
fn openfda_label_search_url(field: &str, value: &str, key_param: &str) -> String {
    format!(
        "https://api.fda.gov/drug/label.json?search=openfda.{field}:%22{}%22&limit=3{}",
        urlencoding::encode(value),
        key_param
    )
}

/// Choose the first matching label that actually has a reaction paragraph.
/// The caller controls field matching because generic and brand fallbacks differ.
fn select_openfda_label<'a>(
    results: &'a [serde_json::Value],
    matches: impl Fn(&serde_json::Value) -> bool,
    reaction_hint: Option<&str>,
) -> Option<(&'a serde_json::Value, String)> {
    for label in results {
        if !matches(label) {
            continue;
        }
        if let Some(paragraph) = select_reaction_paragraph(label, reaction_hint) {
            let clean: String = paragraph.chars().take(420).collect();
            return Some((label, clean));
        }
    }
    None
}

pub async fn fetch_live_literature(
    drug_name: &str,
    generic_en: Option<&str>,
    partner: Option<&str>,
    reaction_hint: Option<&str>,
    data_go_kr_key: Option<&str>,
    report: impl Fn(String),
) -> Vec<LiteratureItem> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .user_agent("ADR-Note/0.1")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let kpic = kpic_direct_url(drug_name);

    let mfds_q = resolve_mfds_korean_query(drug_name);
    let mfds_match_target = if has_hangul(drug_name) {
        drug_name.to_string()
    } else {
        format!("{mfds_q} {drug_name}")
    };

    // 1. 식약처 공공데이터포털 API (허가상세 → e약은요) — 키 등록 시
    let mfds = async {
        let data_key = data_go_kr_key?;
        let svc_key = encode_data_go_kr_service_key(data_key);
        let q = mfds_q.as_str();
        let encoded_q = urlencoding::encode(q);
        let mut found_mfds: Option<(String, Option<String>)> = None;
        report(format!("식약처 허가정보 조회 · {q}"));
        for perm_url in mfds_permission_detail_urls(&svc_key, &encoded_q) {
            if let Ok(resp) = client.get(&perm_url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        found_mfds = parse_data_go_kr_adverse_for(&json, &mfds_match_target);
                        if found_mfds.is_some() {
                            break;
                        }
                    }
                }
            }
        }
        if found_mfds.is_none() {
            let easy_url = format!(
                "https://apis.data.go.kr/1471000/DrbEasyDrugInfoService/getDrbEasyDrugList?serviceKey={svc_key}&itemName={encoded_q}&type=json&numOfRows=10"
            );
            report(format!("식약처 e약은요 조회 · {q}"));
            if let Ok(resp) = client.get(&easy_url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        found_mfds = parse_data_go_kr_adverse_for(&json, &mfds_match_target);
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

    let dur = async {
        let Some(data_key) = data_go_kr_key else {
            return Vec::new();
        };
        let svc_key = encode_data_go_kr_service_key(data_key);
        let encoded_q = urlencoding::encode(mfds_q.as_str());
        let fetch_dur = |op: &'static str, kind_label: &'static str| {
            let url = mfds_dur_url(op, &svc_key, &encoded_q);
            let match_target = mfds_match_target.clone();
            let client = client.clone();
            async move {
                let Ok(resp) = client.get(&url).send().await else {
                    return Vec::new();
                };
                if !resp.status().is_success() {
                    return Vec::new();
                }
                let Ok(json) = resp.json::<serde_json::Value>().await else {
                    return Vec::new();
                };
                parse_mfds_dur_items(&json, &match_target, partner, kind_label)
            }
        };
        let (odsn, cpcty, taboo) = tokio::join!(
            fetch_dur("getOdsnAtentInfoList03", "노인주의"),
            fetch_dur("getCpctyAtentInfoList03", "용량주의"),
            async {
                if partner.is_some() {
                    fetch_dur("getUsjntTabooInfoList03", "병용금기").await
                } else {
                    Vec::new()
                }
            }
        );
        [taboo, odsn, cpcty].into_iter().flatten().collect::<Vec<_>>()
    };

    let domestic_label = async {
        if let Some(query) = kpic.strip_prefix("https://nedrug.mfds.go.kr/searchDrug?itemName=") {
            let query = urlencoding::decode(query).unwrap_or(query.into());
            report(format!("의약품안전나라 검색 · {query} · {kpic}"));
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

    let partner_en = partner.and_then(|p| resolve_english_generic(p, None));
    let brand_candidate = drug_dict::lookup_local_drug(drug_name)
        .and_then(|e| e.en_brand)
        .or_else(|| clean_ascii_brand_candidate(drug_name));

    let fda_pubmed = async {
        let known_english =
            generic_en.is_some() || drug_dict::lookup_local_drug(drug_name).is_some();
        let mut english_ingredients = resolve_english_ingredients(drug_name, generic_en);
        if !known_english {
            if let Some(brand_term) = clean_ascii_brand_candidate(drug_name) {
                let resolved = rxnorm_resolve_ingredients(&client, &brand_term, &report).await;
                if !resolved.is_empty() {
                    english_ingredients = resolved;
                }
            }
        }
        let english_name = english_ingredients.first().cloned();
        let fda = async {
        if english_ingredients.is_empty() && brand_candidate.is_none() {
            return None;
        }
        let fda_key_param = crate::llm::load_secret("openfda_api_key")
            .ok()
            .flatten()
            .map(|k| format!("&api_key={}", urlencoding::encode(k.trim())))
            .unwrap_or_default();
        for en in &english_ingredients {
            let query_url = openfda_label_search_url("generic_name", en, &fda_key_param);
            report(format!("OpenFDA 성분 라벨 조회 · {en}"));
            if let Ok(resp) = client.get(&query_url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        if let Some(results) = json["results"].as_array() {
                            if let Some((label, clean)) = select_openfda_label(
                                results,
                                |label| openfda_generic_matches_ingredient(label, en) && label["id"].is_string(),
                                reaction_hint,
                            ) {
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
        if let Some(brand) = brand_candidate.as_deref() {
            let brand_url = openfda_label_search_url("brand_name", brand, &fda_key_param);
            report(format!("OpenFDA 상품명 폴백 조회 · {brand}"));
            if let Ok(resp) = client.get(&brand_url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        if let Some(results) = json["results"].as_array() {
                            if let Some((label, clean)) = select_openfda_label(
                                results,
                                |label| openfda_brand_matches(label, brand) && label["id"].is_string(),
                                reaction_hint,
                            ) {
                                return Some(LiteratureItem {
                                    drug: format!("{brand} (OpenFDA)"),
                                    role: "2순위 · FDA 라벨".into(),
                                    status: "외부 공신력 문헌 ✓".into(),
                                    quote: format!("“{clean}”"),
                                    source_label: format!("OpenFDA ({brand}) ↗"),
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
        if let Some(en) = english_name.as_deref() {
            let dm_url = format!(
                "https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name={}&pagesize=1",
                urlencoding::encode(en)
            );
            report(format!("DailyMed 라벨 조회 · {en}"));
            if let Ok(resp) = client.get(&dm_url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        if let Some(item) = parse_dailymed_spl_summary(en, &json) {
                            report(format!("DailyMed 라벨 발견 · {en} · {}", item.url));
                            return Some(item);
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
                "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term={}&retmode=json{}",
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
        for pmid in pmids.iter().take(3) {
            report(format!(
                "PubMed 문헌 발견 · PMID {pmid} · https://pubmed.ncbi.nlm.nih.gov/{pmid}/"
            ));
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
        tokio::join!(fda, pubmed)
    };

    // Independent sources run together, while results keep their original priority.
    let (mfds, dur_items, domestic_label, (fda, pubmed_items)) =
        tokio::join!(mfds, dur, domestic_label, fda_pubmed);
    let verified_domestic = domestic_label.filter(|item| !is_link_only_placeholder(item));
    let mut out: Vec<_> = [mfds, verified_domestic].into_iter().flatten().collect();
    out.extend(dur_items);
    if let Some(fda_item) = fda {
        out.push(fda_item);
    }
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

#[cfg(test)]
mod tests {
    use super::{
        classify_mfds_probe_response, clean_ascii_brand_candidate, mfds_dur_url,
        mfds_permission_detail_urls, openfda_label_search_url, resolve_mfds_korean_query,
        select_openfda_label,
    };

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

    #[test]
    fn classifies_mfds_probe_responses_accurately() {
        assert!(!classify_mfds_probe_response(None, "").0);
        let unreg = classify_mfds_probe_response(Some(200), "<returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg>");
        assert!(!unreg.0);
        assert!(unreg.1.contains("반영 대기"));
        let ok = classify_mfds_probe_response(Some(200), r#"{"header":{"resultCode":"00","resultMsg":"NORMAL SERVICE."}}"#);
        assert!(ok.0);
        assert!(ok.1.contains("정상 확인됨"));
        let denied = classify_mfds_probe_response(Some(400), "Bad Request");
        assert!(!denied.0);
        assert!(denied.1.contains("미신청"));
        let limited = classify_mfds_probe_response(
            Some(200),
            "<returnAuthMsg>LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR</returnAuthMsg>",
        );
        assert!(!limited.0);
        assert!(limited.1.contains("일일 호출 한도"));
        let nodata = classify_mfds_probe_response(
            Some(200),
            r#"{"header":{"resultCode":"03","resultMsg":"NODATA_ERROR"}}"#,
        );
        assert!(nodata.0);
        assert!(nodata.1.contains("결과 없음"));
    }

    #[test]
    fn prefers_mfds_permission_v08_before_v06_fallback() {
        let urls = mfds_permission_detail_urls("test-key", "%ED%81%AC%EB%A0%88%EC%8A%A4%ED%86%A0");
        assert!(urls[0].contains("/DrugPrdtPrmsnInfoService08/getDrugPrdtPrmsnDtlInq08?"));
        assert!(urls[1].contains("/DrugPrdtPrmsnInfoService06/getDrugPrdtPrmsnDtlInq05?"));
        assert!(urls[0].contains("serviceKey=test-key"));
        assert!(urls[0].contains("item_name=%ED%81%AC%EB%A0%88%EC%8A%A4%ED%86%A0"));
        let dur_url = mfds_dur_url("getOdsnAtentInfoList03", "test-key", "q");
        assert!(dur_url.contains("/DURPrdlstInfoService03/getOdsnAtentInfoList03?"));
        assert!(dur_url.contains("numOfRows=100"));
    }

    #[test]
    fn ascii_brand_candidate_reuses_shared_noise_tokens() {
        assert_eq!(clean_ascii_brand_candidate("Crestor 10mg tablet"), Some("crestor".into()));
        assert_eq!(clean_ascii_brand_candidate("tablet 10mg IV"), None);
    }

    #[test]
    fn maps_english_brand_to_korean_product_name_for_mfds_query() {
        assert_eq!(resolve_mfds_korean_query("Alpit 5mg IV"), "알피트주사");
        assert_eq!(resolve_mfds_korean_query("아모프렐정"), "아모프렐정");
    }
}
