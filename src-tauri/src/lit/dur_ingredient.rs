use serde_json::Value;

/// 식약처 DUR 성분정보. 품목정보에는 비어 있는 1일 최대용량·투여기간과 성분끼리의 병용금기가 성분코드로 정리되어 있다.
pub(super) struct IngredientDur<'a> {
    pub client: &'a reqwest::Client,
    pub svc_key: &'a str,
}

pub(super) fn ingredient_dur_url(operation: &str, svc_key: &str, field: &str, value: &str, rows: u64) -> String {
    format!(
        "https://apis.data.go.kr/1471000/DURIrdntInfoService03/{operation}?serviceKey={svc_key}&{field}={}&type=json&numOfRows={rows}",
        urlencoding::encode(value)
    )
}

impl IngredientDur<'_> {
    /// 활용신청을 하지 않았거나 응답을 읽지 못하면 `None`이다.
    async fn rows(&self, operation: &str, field: &str, value: &str) -> Option<Vec<Value>> {
        let url = ingredient_dur_url(operation, self.svc_key, field, value, 500);
        let response = self.client.get(url).send().await.ok()?.error_for_status().ok()?;
        let mut json: Value = response.json().await.ok()?;
        if !matches!(json["header"]["resultCode"].as_str(), Some("00" | "03")) {
            return None;
        }
        Some(current_rows(json["body"]["items"].take()))
    }

    /// 내용이 빈 용량주의·투여기간주의 품목에 같은 성분·제형의 한도를 채운다.
    pub(super) async fn fill_limits(&self, products: &mut [Value], kind_label: &str) {
        let (operation, field, name) = match kind_label {
            "용량주의" => ("getCpctyAtentInfoList02", "MAX_QTY", "1일 최대용량"),
            "투여기간주의" => ("getMdctnPdAtentInfoList02", "MAX_DOSAGE_TERM", "최대 투여기간"),
            _ => return,
        };
        let Some(code) = products.first().map(|product| text(product, "INGR_CODE").to_string()) else { return };
        let Some(rows) = self.rows(operation, "ingrCode", &code).await else { return };
        for product in products {
            if text(product, "PROHBT_CONTENT").chars().any(|c| c.is_ascii_digit()) {
                continue;
            }
            if let Some(limit) = limit_for(product, &rows, field) {
                product["PROHBT_CONTENT"] = format!("{name} {limit}").into();
            }
        }
    }

    /// 이 품목의 성분과 병용금기인 성분을 품목정보와 같은 모양으로 준다. 한쪽 성분에만 적힌 조합이 있어 상대 약에서도 찾는다.
    pub(super) async fn contraindicated(&self, product: &Value, partner_names: &[String]) -> Option<Vec<Value>> {
        const OPERATION: &str = "getUsjntTabooInfoList02";
        let code = text(product, "INGR_CODE");
        let mut rows = self.rows(OPERATION, "ingrCode", code).await?;
        for name in partner_names.iter().filter(|name| !name.is_ascii()) {
            let reversed = self.rows(OPERATION, "ingrKorName", name).await.unwrap_or_default();
            rows.extend(reversed.into_iter().filter(|row| text(row, "MIXTURE_INGR_CODE") == code).map(|mut row| {
                row["MIXTURE_INGR_KOR_NAME"] = row["INGR_KOR_NAME"].clone();
                row["MIXTURE_INGR_ENG_NAME"] = row["INGR_ENG_NAME"].clone();
                row["MIXTURE_MIX_TYPE"] = row["MIX_TYPE"].clone();
                row
            }));
        }
        // 복합제 조합에만 걸린 금기는 성분 하나만 보고는 판단할 수 없다.
        rows.retain(|row| ["MIX_TYPE", "MIXTURE_MIX_TYPE"].iter().all(|key| text(row, key) != "복합"));
        for row in &mut rows {
            row["ITEM_NAME"] = product["ITEM_NAME"].clone();
        }
        Some(rows)
    }
}

/// 성분정보는 품목정보와 달리 행마다 `item`으로 한 번 더 감싼다. 지난 고시(`삭제`)는 뺀다.
fn current_rows(items: Value) -> Vec<Value> {
    let Value::Array(rows) = items else { return Vec::new() };
    rows.into_iter()
        .map(|mut row| if row["item"].is_object() { row["item"].take() } else { row })
        .filter(|row| text(row, "DEL_YN") != "삭제")
        .collect()
}

fn text<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().map_or("", str::trim)
}

/// `[D000011]Valsartan(발사르탄)/[D000152]…`에 적힌 DUR 성분코드.
fn mixed_codes(row: &Value) -> Vec<&str> {
    let mut codes: Vec<&str> = text(row, "MIX_INGR")
        .split('[')
        .filter_map(|part| part.split_once(']').map(|(code, _)| code))
        .filter(|code| code.starts_with('D'))
        .collect();
    codes.sort_unstable();
    codes
}

/// 성분과 단일·복합 구성이 같은 고시에서 한도를 고른다. 제형이 같은 고시가 없으면 제형을 함께 적어 모두 보여 준다.
fn limit_for(product: &Value, rows: &[Value], field: &str) -> Option<String> {
    let same: Vec<&Value> = rows
        .iter()
        .filter(|row| {
            !text(row, field).is_empty()
                && text(row, "INGR_CODE") == text(product, "INGR_CODE")
                && text(row, "MIX_TYPE") == text(product, "MIX_TYPE")
                && mixed_codes(row) == mixed_codes(product)
        })
        .collect();
    let form = text(product, "FORM_NAME");
    let exact: Vec<&Value> =
        same.iter().copied().filter(|row| text(row, "FORM_NAME").split('/').any(|name| name.trim() == form)).collect();
    let chosen = if exact.is_empty() { same } else { exact };
    let mut limits: Vec<String> = Vec::new();
    let several = chosen.iter().any(|row| text(row, field) != text(chosen[0], field));
    for row in chosen {
        let form = text(row, "FORM_NAME");
        let limit = if several && !form.is_empty() { format!("{} ({form})", text(row, field)) } else { text(row, field).to_string() };
        if !limits.contains(&limit) {
            limits.push(limit);
        }
    }
    (!limits.is_empty()).then(|| limits.join(", "))
}

#[cfg(test)]
mod tests {
    use super::{current_rows, ingredient_dur_url, limit_for};
    use serde_json::json;

    #[test]
    fn asks_by_ingredient_code() {
        let url = ingredient_dur_url("getCpctyAtentInfoList02", "test-key", "ingrKorName", "합성", 500);
        assert!(url.contains("DURIrdntInfoService03/getCpctyAtentInfoList02?serviceKey=test-key&ingrKorName=%ED%95%A9"));
    }

    #[test]
    fn unwraps_rows_and_drops_withdrawn_notices() {
        let rows = current_rows(json!([
            { "item": { "INGR_CODE": "D1", "DEL_YN": "정상" } }, { "item": { "INGR_CODE": "D2", "DEL_YN": "삭제" } }, { "INGR_CODE": "D3" }
        ]));
        assert_eq!(rows.iter().map(|row| row["INGR_CODE"].as_str().unwrap()).collect::<Vec<_>>(), ["D1", "D3"]);
        assert!(current_rows(json!("")).is_empty());
    }

    #[test]
    fn picks_the_limit_of_the_same_ingredient_mix_and_form() {
        let rows = [
            json!({ "INGR_CODE": "D1", "MIX_TYPE": "단일", "FORM_NAME": "나정/필름코팅정", "MAX_QTY": "합성염 10밀리그램" }),
            json!({ "INGR_CODE": "D1", "MIX_TYPE": "단일", "FORM_NAME": "서방성필름코팅정", "MAX_QTY": "합성염 12.5밀리그램" }),
            json!({ "INGR_CODE": "D1", "MIX_TYPE": "복합", "MIX_INGR": "[D2]Other(다른성분)", "FORM_NAME": "정제", "MAX_QTY": "합성염 5밀리그램/다른성분 320밀리그램" }),
            json!({ "INGR_CODE": "D9", "MIX_TYPE": "단일", "FORM_NAME": "필름코팅정", "MAX_QTY": "무관 1밀리그램" }),
        ];
        let product = |mix: &str, codes: &str, form: &str| json!({ "INGR_CODE": "D1", "MIX_TYPE": mix, "MIX_INGR": codes, "FORM_NAME": form });
        let limit = |mix: &str, codes: &str, form: &str| limit_for(&product(mix, codes, form), &rows, "MAX_QTY");
        assert_eq!(limit("단일", "[M7]합성염", "필름코팅정").as_deref(), Some("합성염 10밀리그램"));
        assert_eq!(limit("단일", "", "장용정").as_deref(), Some("합성염 10밀리그램 (나정/필름코팅정), 합성염 12.5밀리그램 (서방성필름코팅정)"));
        assert_eq!(limit("복합", "[D2]Other(다른성분)", "정제").as_deref(), Some("합성염 5밀리그램/다른성분 320밀리그램"));
        assert_eq!(limit("복합", "[D3]Third(셋째)", "정제"), None);
        assert_eq!(limit_for(&product("단일", "", "필름코팅정"), &rows, "MAX_DOSAGE_TERM"), None);
    }
}
