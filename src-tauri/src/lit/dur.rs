use super::dur_ingredient::IngredientDur;
use super::mfds_match::extract_strength_token;
use super::{
    decode_html_entities, drug_dict, resolve_english_ingredients, strip_korean_salts, LiteratureItem,
    DRUG_NOISE_TOKENS,
};

const KOREAN_FORM_TOKENS: &[&str] = &[
    "캡슐", "주사", "시럽", "연고", "크림", "과립", "정제", "서방정", "액제", "산제",
];

fn is_meaningful_partner_token(token: &str) -> bool {
    token.chars().count() >= 2
        && !token.chars().any(|c| c.is_ascii_digit())
        && !DRUG_NOISE_TOKENS.contains(&token)
        && !KOREAN_FORM_TOKENS.contains(&token)
}

fn partner_match_tokens(partner: &str) -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    let clean = strip_korean_salts(partner);
    for tok in clean.split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | ',' | '/' | '+')) {
        let t = tok.trim().to_lowercase();
        if is_meaningful_partner_token(&t) && !tokens.contains(&t) {
            tokens.push(t);
        }
    }
    if let Some(entry) = drug_dict::lookup_local_drug(partner) {
        let ko = entry.ko_name.to_lowercase();
        if is_meaningful_partner_token(&ko) && !tokens.contains(&ko) {
            tokens.push(ko);
        }
        for ing in entry.ingredients {
            if is_meaningful_partner_token(&ing) && !tokens.contains(&ing) {
                tokens.push(ing);
            }
        }
    }
    for ing in resolve_english_ingredients(partner, None) {
        if is_meaningful_partner_token(&ing) && !tokens.contains(&ing) {
            tokens.push(ing);
        }
    }
    tokens
}

/// 식약처 검색은 이름 일부만 같아도 돌려주므로 `타이레놀정`에 `우먼스타이레놀정`이 섞인다.
/// 요청한 이름으로 시작하거나, 앞에 붙은 말이 제조사 이름이거나, 요청한 이름이 그 품목의 성분명일 때만 같은 약으로 본다.
fn is_asked_product(item: &serde_json::Value, item_name: &str, asked_name: &str) -> bool {
    if asked_name.is_empty() {
        return false;
    }
    let maker = item["ENTP_NAME"].as_str().unwrap_or("");
    if item_name.to_lowercase().split_once(asked_name).is_some_and(|(before, _)| maker.contains(before.trim())) {
        return true;
    }
    ["INGR_NAME", "INGR_KOR_NAME"]
        .iter()
        .filter_map(|key| item[*key].as_str().map(|name| name.trim().to_lowercase()))
        .any(|name| !name.is_empty() && (asked_name.contains(&name) || name.starts_with(asked_name)))
}

/// 품목정보에서 이 약의 주의 항목을 찾고, 비어 있는 한도와 병용금기는 성분정보에서 채운다.
/// 성분정보를 신청하지 않은 사용자는 품목정보만으로 찾는다. 병용금기는 한 품목에 수백 건이 등록되어 첫 100건에 상대 약이
/// 없으면 500건씩 2,000건까지 이어 읽는다(조코정 550건에서 클래리트로마이신은 100건 뒤).
pub(super) async fn fetch_mfds_dur_items(
    ingredient: &IngredientDur<'_>,
    page_url: impl Fn(u64, u64) -> String,
    drug_name: &str,
    partner: Option<&str>,
    kind_label: &str,
) -> Vec<LiteratureItem> {
    fetch_mfds_dur_items_with(
        ingredient,
        page_url,
        drug_name,
        partner,
        kind_label,
        |product, partner_names| async move {
            ingredient.contraindicated(&product, &partner_names).await
        },
    )
    .await
}

async fn fetch_mfds_dur_items_with<F, Fut>(
    ingredient: &IngredientDur<'_>,
    page_url: impl Fn(u64, u64) -> String,
    drug_name: &str,
    partner: Option<&str>,
    kind_label: &str,
    mut lookup_contraindicated: F,
) -> Vec<LiteratureItem>
where
    F: FnMut(serde_json::Value, Vec<String>) -> Fut,
    Fut: std::future::Future<Output = Option<Vec<serde_json::Value>>>,
{
    let mut tried_ingr_codes: Vec<String> = Vec::new();
    for (rows, page) in [(100, 1), (500, 1), (500, 2), (500, 3), (500, 4)] {
        let request = ingredient.client.get(page_url(rows, page)).timeout(std::time::Duration::from_secs(15)).send();
        let Ok(response) = request.await.and_then(reqwest::Response::error_for_status) else { break };
        let Ok(mut json) = response.json::<serde_json::Value>().await else { break };
        let total = json["body"]["totalCount"].as_u64().unwrap_or(0);
        let asked = asked_name(drug_name);
        if let Some(products) = json["body"]["items"].as_array_mut() {
            products.retain(|item| is_asked_product(item, item["ITEM_NAME"].as_str().unwrap_or(""), &asked));
            ingredient.fill_limits(products, kind_label).await;
        }
        let found = parse_mfds_dur_items(&json, drug_name, partner, kind_label);
        if !found.is_empty() {
            return found;
        }
        // 노인주의·용량주의는 같은 품목의 함량 차이뿐이라 첫 쪽이면 충분하다.
        if kind_label != "병용금기" || rows * page >= total {
            break;
        }
        if let Some(product) = json["body"]["items"].get(0).filter(|_| page == 1) {
            let ingr_code = product["INGR_CODE"].as_str().unwrap_or("").trim().to_string();
            if !tried_ingr_codes.contains(&ingr_code) {
                tried_ingr_codes.push(ingr_code);
                let partner_names = partner.map(partner_match_tokens).unwrap_or_default();
                if let Some(matched_rows) = lookup_contraindicated(product.clone(), partner_names).await {
                    let json = serde_json::json!({ "body": { "items": matched_rows } });
                    let found = parse_mfds_dur_items(&json, drug_name, partner, kind_label);
                    if !found.is_empty() {
                        return found;
                    }
                }
            }
        }
    }
    Vec::new()
}

/// 함량·성분명을 뺀 제품 이름.
fn asked_name(drug_name: &str) -> String {
    let clean = strip_korean_salts(drug_name);
    clean.split(|c: char| c.is_whitespace() || c == '(').next().unwrap_or("").to_lowercase()
}

/// 식약처 DUR API 응답 JSON에서 병용금기·노인주의·용량주의 근거 항목을 모두 추출한다(중복 제거, 항목당 최대 5건).
fn parse_mfds_dur_items(
    json: &serde_json::Value,
    drug_name: &str,
    partner: Option<&str>,
    kind_label: &str,
) -> Vec<LiteratureItem> {
    let Some(items) = json["body"]["items"].as_array() else {
        return Vec::new();
    };
    let partner_tokens = partner.map(partner_match_tokens).unwrap_or_default();
    let clean_q = strip_korean_salts(drug_name);
    let q = clean_q.split_whitespace().next().unwrap_or(drug_name).trim();
    let asked_name = asked_name(drug_name);
    // 같은 문구가 함량마다 반복되므로 요청한 함량의 품목을 앞에 두고 한 번만 싣는다.
    let asked_strength = extract_strength_token(drug_name);
    let mut items: Vec<&serde_json::Value> = items.iter().collect();
    items.sort_by_key(|item| {
        asked_strength.is_some() && extract_strength_token(item["ITEM_NAME"].as_str().unwrap_or("")) != asked_strength
    });
    let mut results: Vec<LiteratureItem> = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    for item in items {
        let Some(item_name) = item["ITEM_NAME"].as_str().map(|name| decode_html_entities(name.trim())) else {
            continue;
        };
        if !is_asked_product(item, &item_name, &asked_name) {
            continue;
        }
        if kind_label == "병용금기" {
            let mix_text = format!(
                "{} {} {}",
                item["MIXTURE_ITEM_NAME"].as_str().unwrap_or(""),
                item["MIXTURE_INGR_KOR_NAME"].as_str().unwrap_or(""),
                item["MIXTURE_INGR_ENG_NAME"].as_str().unwrap_or("")
            )
            .to_lowercase();
            if !partner_tokens.iter().any(|tok| mix_text.contains(tok)) {
                continue;
            }
        }

        // 식약처는 주의 품목이라는 표시만 주고 내용을 비워 두기도 한다. 무엇을 주의할지 모르는 안내는 싣지 않는다.
        let Some(content) = ["PROHBT_CONTENT", "REMARK"]
            .iter()
            .find_map(|key| item[*key].as_str().map(str::trim).filter(|text| !text.is_empty()))
            .map(decode_html_entities)
        else {
            continue;
        };
        // 용량주의의 내용 칸에는 `모든 제형` 같은 적용 범위만 적히기도 한다. 용량이 있어야 뜻이 있다.
        if kind_label == "용량주의" && !content.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }
        let mix_name = (kind_label == "병용금기").then(|| {
            decode_html_entities(
                item["MIXTURE_INGR_KOR_NAME"]
                    .as_str()
                    .or_else(|| item["MIXTURE_ITEM_NAME"].as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(partner.unwrap_or("병용약")),
            )
        });
        let notice = match mix_name {
            Some(mix_name) => format!("+ {mix_name}: {content}"),
            None => format!(": {content}"),
        };
        if seen.contains(&notice) {
            continue;
        }
        let quote = format!("[{kind_label}] {item_name}{}{notice}", if notice.starts_with('+') { " " } else { "" });
        seen.push(notice);
        results.push(LiteratureItem {
            drug: item_name,
            role: "1순위 · 식약처 DUR 안전정보".into(),
            status: "실시간 확인됨 ✓".into(),
            quote: quote.chars().take(420).collect(),
            source_label: format!("식약처 DUR · {kind_label} ↗"),
            url: format!("https://nedrug.mfds.go.kr/searchDrug?itemName={}", urlencoding::encode(q)),
            abstract_text: None,
        });
        if results.len() >= 5 {
            break;
        }
    }

    results
}

#[cfg(test)]
mod pagination_tests;

#[cfg(test)]
mod tests {
    use super::{parse_mfds_dur_items, partner_match_tokens};

    #[test]
    fn reads_taboo_and_elderly_notices() {
        let dur_taboo = serde_json::json!({
            "body": {
                "items": [{
                    "ITEM_NAME": "심바로드정20밀리그램(심바스타틴)",
                    "MIXTURE_INGR_KOR_NAME": "이트라코나졸",
                    "MIXTURE_INGR_ENG_NAME": "Itraconazole",
                    "PROHBT_CONTENT": "횡문근융해증"
                }]
            }
        });
        let taboo_hits = parse_mfds_dur_items(&dur_taboo, "심바로드정", Some("이트라코나졸 100mg"), "병용금기");
        assert!(taboo_hits[0].quote.contains("횡문근융해증"));
        assert!(parse_mfds_dur_items(&dur_taboo, "심바로드정", Some("아세트아미노펜"), "병용금기").is_empty());

        let dur_age = serde_json::json!({
            "body": {
                "items": [{
                    "ITEM_NAME": "졸피람정10밀리그램",
                    "PROHBT_CONTENT": "노인에서 낙상 및 골절 위험 증가"
                }]
            }
        });
        let age_hits = parse_mfds_dur_items(&dur_age, "졸피람정", None, "노인주의");
        assert!(age_hits[0].quote.contains("[노인주의]"));
    }

    #[test]
    fn dur_warning_requires_matching_item_name() {
        let json = serde_json::json!({
            "body": {
                "items": [{
                    "ITEM_NAME": "무관정10밀리그램",
                    "PROHBT_CONTENT": "무관한 경고"
                }]
            }
        });
        assert!(parse_mfds_dur_items(&json, "졸피람정", None, "노인주의").is_empty());

        let matching = serde_json::json!({
            "body": {
                "items": [{
                    "ITEM_NAME": "졸피람정10밀리그램",
                    "PROHBT_CONTENT": "노인에서 낙상 및 골절 위험 증가"
                }]
            }
        });
        assert!(!parse_mfds_dur_items(&matching, "졸피람정", None, "노인주의").is_empty());

        let ingredient_matching = serde_json::json!({
            "body": {
                "items": [{
                    "ITEM_NAME": "졸피정10밀리그램",
                    "INGR_NAME": "졸피람",
                    "PROHBT_CONTENT": "노인에서 낙상 및 골절 위험 증가"
                }]
            }
        });
        assert!(!parse_mfds_dur_items(&ingredient_matching, "졸피람", None, "노인주의").is_empty());
    }

    #[test]
    fn partner_tokens_ignore_dose_numbers_and_noise_units() {
        let tokens = partner_match_tokens("아세트아미노펜 100mg 정 IV");
        assert!(tokens.contains(&"아세트아미노펜".to_string()));
        assert!(!tokens.iter().any(|t| t.contains("100mg")));
        assert!(!tokens.iter().any(|t| t == "mg" || t == "iv" || t == "정"));
    }

    #[test]
    fn partner_tokens_ignore_korean_dosage_forms() {
        let tokens = partner_match_tokens("이트라코나졸 캡슐 100mg");
        assert!(tokens.contains(&"이트라코나졸".to_string()));
        assert!(!tokens.iter().any(|t| t == "캡슐"));
    }

    #[test]
    fn dur_taboo_does_not_match_unrelated_partner_dose_tokens() {
        let json = serde_json::json!({
            "body": {
                "items": [
                    {
                        "ITEM_NAME": "심바로드정20밀리그램",
                        "MIXTURE_ITEM_NAME": "무관정 100mg",
                        "MIXTURE_INGR_KOR_NAME": "무관성분",
                        "PROHBT_CONTENT": "무관한 경고"
                    },
                    {
                        "ITEM_NAME": "심바로드정20밀리그램",
                        "MIXTURE_ITEM_NAME": "아세트아미노펜정 500mg",
                        "MIXTURE_INGR_KOR_NAME": "아세트아미노펜",
                        "PROHBT_CONTENT": "실제 병용금기 경고 1"
                    },
                    {
                        "ITEM_NAME": "심바로드정20밀리그램",
                        "MIXTURE_ITEM_NAME": "아세트아미노펜 서방정 650mg",
                        "MIXTURE_INGR_KOR_NAME": "아세트아미노펜",
                        "PROHBT_CONTENT": "실제 병용금기 경고 2"
                    }
                ]
            }
        });
        let chosen = parse_mfds_dur_items(&json, "심바로드정", Some("아세트아미노펜 100mg"), "병용금기");
        assert_eq!(chosen.len(), 2);
        assert!(chosen[0].quote.contains("실제 병용금기 경고 1"));
        assert!(chosen[1].quote.contains("실제 병용금기 경고 2"));
        assert!(!chosen.iter().any(|item| item.quote.contains("무관한 경고")));
    }

    #[test]
    fn skips_notices_that_do_not_say_what_to_watch_for() {
        let dose = |content: serde_json::Value, remark: serde_json::Value| serde_json::json!({ "body": { "items": [
            { "ITEM_NAME": "합성약정10밀리그램", "PROHBT_CONTENT": content, "REMARK": remark }
        ] } });
        let empty = serde_json::Value::Null;
        for json in [dose(empty.clone(), empty.clone()), dose("".into(), " ".into()), dose("모든 제형".into(), "단일제·복합제 포함".into())] {
            assert!(parse_mfds_dur_items(&json, "합성약정", None, "용량주의").is_empty(), "{json}");
        }
        assert!(parse_mfds_dur_items(&dose(empty.clone(), empty), "합성약정", None, "노인주의").is_empty());
        let limit = parse_mfds_dur_items(&dose("합성성분 3,000mg".into(), "복합제".into()), "합성약정", None, "용량주의");
        assert_eq!(limit[0].quote, "[용량주의] 합성약정10밀리그램: 합성성분 3,000mg");
    }

    #[test]
    fn repeats_the_same_notice_once_for_the_requested_strength() {
        let json = serde_json::json!({ "body": { "items": [
            { "ITEM_NAME": "합성약정5밀리그램", "PROHBT_CONTENT": "소량으로 신중투여" },
            { "ITEM_NAME": "합성약정10밀리그램", "PROHBT_CONTENT": "소량으로 신중투여" }
        ] } });
        let hits = parse_mfds_dur_items(&json, "합성약정 10mg", None, "노인주의");
        assert_eq!(hits.iter().map(|item| item.quote.as_str()).collect::<Vec<_>>(), ["[노인주의] 합성약정10밀리그램: 소량으로 신중투여"]);
    }

    #[test]
    fn keeps_only_the_requested_product() {
        // 식약처 검색은 이름 가운데가 같은 품목도 돌려준다.
        let other = serde_json::json!({ "body": { "items": [
            { "ITEM_NAME": "우먼스합성약정", "ENTP_NAME": "(주)제조사제약", "INGR_NAME": "합성성분", "PROHBT_CONTENT": "합성성분 3,000mg" }
        ] } });
        assert!(parse_mfds_dur_items(&other, "합성약정 500mg", None, "용량주의").is_empty());
        // 제조사 이름이 앞에 붙은 품목은 같은 약이다.
        let maker = serde_json::json!({ "body": { "items": [
            { "ITEM_NAME": "제조사합성성분정10밀리그램", "ENTP_NAME": "(주)제조사제약", "INGR_NAME": "합성성분칼슘", "PROHBT_CONTENT": "합성성분 20mg" }
        ] } });
        assert_eq!(parse_mfds_dur_items(&maker, "합성성분정 10mg", None, "용량주의").len(), 1);
        // 성분명으로 물으면 이름이 다른 품목도 성분이 같으면 같은 약이다. 염 이름은 품목 쪽에만 적혀 있다.
        let brand = serde_json::json!({ "body": { "items": [
            { "ITEM_NAME": "상품약정10밀리그램(합성성분칼슘)", "ENTP_NAME": "(주)제조사제약", "INGR_NAME": "합성성분칼슘", "PROHBT_CONTENT": "합성성분 20mg" }
        ] } });
        assert_eq!(parse_mfds_dur_items(&brand, "합성성분 synthetic", None, "용량주의").len(), 1);
    }
}
