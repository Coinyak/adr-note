use regex::Regex;
use serde::{Deserialize, Serialize};

pub mod audit;
pub mod drug_dict;
mod lookup; mod progress;
pub use lookup::{check_mfds_apis, fetch_live_literature, MfdsApiCheckItem};
pub use audit::{audit_citations, CitationAuditItem};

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

fn extract_mfds_item_snippet(item: &serde_json::Value, re_tags: &Regex) -> Option<String> {
    if let Some(nb) = item["NB_DOC_DATA"].as_str() {
        if let Some(snippet) = slice_adverse_reactions_from_doc(nb, 500) {
            return Some(snippet);
        }
    }
    if let Some(se) = item["seQesitm"].as_str() {
        let plain = re_tags.replace_all(se, " ");
        let normalized = plain.split_whitespace().collect::<Vec<_>>().join(" ");
        if !normalized.is_empty() {
            return Some(normalized.chars().take(500).collect());
        }
    }
    None
}

/// 식약처 API 후보(최대 10건) 중 요청 제품명·함량·제형·제조사와 가장 일치하는 항목의 이상반응 문구와 제품 라벨을 선택한다.
pub fn parse_data_go_kr_adverse_for(
    json: &serde_json::Value,
    query_drug: &str,
) -> Option<(String, Option<String>)> {
    let items = json["body"]["items"].as_array()?;
    let re_tags = Regex::new(r"<[^>]+>").unwrap();
    let q_clean = strip_korean_salts(query_drug).to_lowercase();
    let q_first = q_clean
        .split(|c: char| c.is_whitespace() || c == '(')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    let q_strength = extract_strength_token(query_drug);
    let q_form = extract_dosage_form_tag(query_drug);
    let q_variant = extract_variant_tag(query_drug);
    let q_company = extract_company_stem(query_drug);

    let mut best: Option<(i32, usize, String, Option<String>)> = None;

    for (idx, item) in items.iter().enumerate() {
        let Some(snippet) = extract_mfds_item_snippet(item, &re_tags) else {
            continue;
        };
        let item_name = item["ITEM_NAME"]
            .as_str()
            .or_else(|| item["itemName"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let entp_name = item["ENTP_NAME"]
            .as_str()
            .or_else(|| item["entpName"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let mut score: i32 = 0;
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
                    Some(ref cs) if cs == qs => score += 30,
                    Some(_) => score -= 15,
                    None => {}
                }
            }
            if let Some(qf) = q_form {
                match extract_dosage_form_tag(name) {
                    Some(cf) if cf == qf => score += 20,
                    Some(_) => score -= 10,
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
    let translated_hint = extract_reaction_pubmed_term(reaction_hint)
        .unwrap_or_default()
        .to_lowercase();
    let combined_hint = format!("{hint_raw} {translated_hint}");
    let hint_tokens: Vec<String> = combined_hint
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

const KO_EN_GENERIC_MAP: &[(&[&str], &str)] = &[
    (&["다잘렉스", "darzalex"], "daratumumab"),
    (&["벨케이드", "velcade"], "bortezomib"),
    (&["덱사메타손"], "dexamethasone"),
    (&["노바스크", "암로디핀"], "amlodipine"),
    (&["트리돌", "트라마돌", "tridol"], "tramadol"),
    (&["울트라세트", "울트라셋", "울트라샛", "ultracet"], "tramadol"),
    (&["맥페란", "메토클로프라미드", "macperan"], "metoclopramide"),
    (&["나세아", "라모세트론", "nasea"], "ramosetron"),
    (&["세파제돈", "cefazedone"], "cefazedone"),
    (&["네비레트", "네비볼롤", "nebilet"], "nebivolol"),
    (&["카나브", "피마사르탄", "kanarb"], "fimasartan"),
    (&["플라빅스", "클로피도그렐", "plavix"], "clopidogrel"),
    (&["판토라인", "판토프라졸", "pantoline"], "pantoprazole"),
    (&["에페시나스", "아세클로페낙", "epesinace"], "aceclofenac"),
    (&["아세트펜", "acetphen"], "acetaminophen"),
    (&["피라진아미드"], "pyrazinamide"),
    (&["리팜핀", "리팜피신"], "rifampin"),
    (&["마이암부톨", "에탐부톨"], "ethambutol"),
    (&["페치딘", "페티딘", "pethidine"], "meperidine"),
    (&["나로핀", "로피바카인", "naropin"], "ropivacaine"),
    (&["이소니아지드", "유한짓"], "isoniazid"),
    (&["아세트아미노펜", "타이레놀", "paracetamol"], "acetaminophen"),
    (&["세프트리악손"], "ceftriaxone"),
    (&["반코마이신"], "vancomycin"),
    (&["암포테리신"], "amphotericin b"),
    (&["시프로플록사신"], "ciprofloxacin"),
    (&["레보플록사신"], "levofloxacin"),
    (&["메트포르민"], "metformin"),
    (&["아스피린"], "aspirin"),
    (&["이부프로펜"], "ibuprofen"),
    (&["알로푸리놀"], "allopurinol"),
    (&["카르바마제핀"], "carbamazepine"),
];

pub(crate) const DRUG_NOISE_TOKENS: &[&str] = &[
    "mg", "mcg", "ug", "kg", "ml", "iu", "meq", "mmol", "hr", "hrs", "day", "days",
    "iv", "sc", "sq", "im", "po", "sl", "pr", "inh", "top", "ophth", "it", "ia",
    "tab", "tabs", "tablet", "tablets", "cap", "caps", "capsule", "capsules",
    "inj", "injection", "sol", "solution", "susp", "suspension", "syr", "syrup",
    "premix", "cream", "oint", "ointment", "patch", "vial", "amp", "ampoule", "prefilled", "syringe",
    "sr", "er", "xr", "cr", "dr", "mr", "xl", "la", "semi", "jr", "forte", "ds",
    "od", "qd", "bid", "tid", "qid", "prn",
    "hcl", "hydrochloride", "sodium", "potassium", "calcium", "magnesium",
    "sulfate", "sulphate", "maleate", "besylate", "mesylate", "tartrate",
    "citrate", "phosphate", "acetate", "succinate", "fumarate", "nitrate",
    "chloride", "bromide", "hydrate", "monohydrate", "dihydrate", "hemihydrate",
    "trihydrate", "anhydrous", "liposomal", "pegylated",
];

const KO_ADR_TO_EN: &[(&[&str], &str)] = &[
    (&["주입관련반응", "주입 관련 반응", "주입반응", "irr"], "infusion reaction"),
    (&["아나필락시스", "과민성 쇼크"], "anaphylaxis"),
    (&["과민반응", "알레르기"], "hypersensitivity"),
    (&["스티븐스", "sjs"], "Stevens-Johnson syndrome"),
    (&["중독성표피괴사", "ten"], "toxic epidermal necrolysis"),
    (&["dress", "호산구증가"], "DRESS syndrome"),
    (&["간독성", "간손상", "간수치"], "hepatotoxicity"),
    (&["신독성", "급성신손상", "급성 신손상"], "nephrotoxicity"),
    (&["횡문근융해"], "rhabdomyolysis"),
    (&["호중구감소"], "neutropenia"),
    (&["혈소판감소"], "thrombocytopenia"),
    (&["범혈구감소"], "pancytopenia"),
    (&["저혈당"], "hypoglycemia"),
    (&["저혈압"], "hypotension"),
    (&["고혈압"], "hypertension"),
    (&["두드러기"], "urticaria"),
    (&["소양감", "가려움"], "pruritus"),
    (&["발진", "홍반"], "rash"),
    (&["호흡곤란"], "dyspnea"),
    (&["기관지경련"], "bronchospasm"),
    (&["부정맥", "qt 연장", "qt연장"], "arrhythmia"),
    (&["경련", "발작"], "seizure"),
    (&["신경병증"], "neuropathy"),
    (&["출혈"], "hemorrhage"),
    (&["어지럼", "현기증"], "dizziness"),
    (&["두통"], "headache"),
    (&["설사"], "diarrhea"),
    (&["오심", "구역"], "nausea"),
    (&["구토"], "vomiting"),
    (&["발열"], "fever"),
    (&["오한"], "chills"),
];

fn clean_english_ingredient_segment(segment: &str) -> Option<String> {
    let mut kept: Vec<String> = Vec::new();
    for raw in segment.split(|c: char| !c.is_ascii_alphanumeric() && c != '-') {
        let trimmed = raw.trim_matches('-');
        if trimmed.is_empty() || trimmed.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }
        let low = trimmed.to_ascii_lowercase();
        if DRUG_NOISE_TOKENS.contains(&low.as_str()) {
            continue;
        }
        let is_amph_b = low == "b" && kept.last().is_some_and(|prev| prev == "amphotericin");
        if low.len() >= 3 || is_amph_b {
            kept.push(low);
        }
    }
    if kept.iter().any(|w| w.len() >= 3) {
        Some(kept.join(" "))
    } else {
        None
    }
}

fn collect_english_from_segments(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for part in text.split(['·', ',', ';', '/', '+']) {
        if let Some(cleaned) = clean_english_ingredient_segment(part) {
            if !out.contains(&cleaned) {
                out.push(cleaned);
            }
        }
    }
    out
}

fn collect_english_with_parens(text: &str) -> Vec<String> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    let re_parens = Regex::new(r"\(([^)]*)\)").unwrap();
    for caps in re_parens.captures_iter(text) {
        let found = collect_english_from_segments(&caps[1]);
        if !found.is_empty() {
            return found;
        }
    }
    let outside = re_parens.replace_all(text, " ");
    collect_english_from_segments(&outside)
}

fn push_prioritized_ingredients(mut list: Vec<String>) -> Vec<String> {
    if list.len() > 1 {
        if let Some(idx) = list.iter().position(|x| x != "acetaminophen" && x != "paracetamol") {
            if idx > 0 {
                let active = list.remove(idx);
                list.insert(0, active);
            }
        }
    }
    list.truncate(2);
    list
}

fn push_unique_ingredient(out: &mut Vec<String>, candidate: String) {
    let trimmed = candidate.trim().to_lowercase();
    if trimmed.is_empty() {
        return;
    }
    if let Some(entry) = drug_dict::lookup_local_drug(&trimmed) {
        if entry
            .en_brand
            .as_deref()
            .is_some_and(|b| b.eq_ignore_ascii_case(&trimmed))
        {
            for ing in entry.ingredients {
                if !out.contains(&ing) {
                    out.push(ing);
                }
            }
            return;
        }
    }
    if !out.contains(&trimmed) {
        out.push(trimmed);
    }
}

/// 복합제를 포함해 OpenFDA·PubMed 조회에 사용할 영문 성분명 목록(최대 2종, 주성분 우선)을 추출한다.
pub fn resolve_english_ingredients(drug_name: &str, generic_en: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(en_raw) = generic_en {
        for cand in collect_english_with_parens(en_raw) {
            push_unique_ingredient(&mut out, cand);
        }
        // 프론트엔드가 단일 성분을 명시한 복합제 보조 성분 요청은 상품명 기반 재정렬을 건너뛴다.
        if out.len() == 1 && !en_raw.contains(['/', ',', ';', '+', '·']) {
            return out;
        }
    }
    for cand in collect_english_with_parens(drug_name) {
        push_unique_ingredient(&mut out, cand);
    }
    if let Some(entry) = drug_dict::lookup_local_drug(drug_name)
        .or_else(|| generic_en.and_then(drug_dict::lookup_local_drug))
    {
        for ing in entry.ingredients {
            if !out.contains(&ing) {
                out.push(ing);
            }
        }
    }
    let combined = format!("{} {}", generic_en.unwrap_or(""), drug_name).to_lowercase();
    for (keys, generic) in KO_EN_GENERIC_MAP {
        if keys.iter().any(|k| combined.contains(k)) {
            let g = (*generic).to_string();
            if !out.contains(&g) {
                out.push(g);
            }
        }
    }
    if (combined.contains("울트라세트") || combined.contains("울트라셋") || combined.contains("울트라샛") || combined.contains("ultracet"))
        && !out.iter().any(|x| x == "acetaminophen")
    {
        out.push("acetaminophen".to_string());
    }
    push_prioritized_ingredients(out)
}

/// 약물명과 힌트에서 OpenFDA/PubMed 조회에 사용할 대표 영문 성분명을 추출한다.
pub fn resolve_english_generic(drug_name: &str, generic_en: Option<&str>) -> Option<String> {
    resolve_english_ingredients(drug_name, generic_en).into_iter().next()
}

pub fn is_link_only_placeholder(item: &LiteratureItem) -> bool {
    let status = item.status.trim();
    status.contains("본문 미추출")
        || status == "직접 링크 연결됨"
        || status == "허가사항 직접 확인"
}

fn openfda_generic_matches_ingredient(label: &serde_json::Value, ingredient: &str) -> bool {
    let Ok(word_re) = Regex::new(&format!(r"(?i)\b{}\b", regex::escape(ingredient.trim()))) else {
        return false;
    };
    label["openfda"]["generic_name"]
        .as_array()
        .is_some_and(|names| {
            names
                .iter()
                .filter_map(|n| n.as_str())
                .any(|name| word_re.is_match(name))
        })
}

fn openfda_brand_matches(label: &serde_json::Value, brand: &str) -> bool {
    let Ok(word_re) = Regex::new(&format!(r"(?i)\b{}\b", regex::escape(brand.trim()))) else {
        return false;
    };
    label["openfda"]["brand_name"]
        .as_array()
        .is_some_and(|names| {
            names
                .iter()
                .filter_map(|n| n.as_str())
                .any(|name| word_re.is_match(name))
        })
}

/// NLM RxNav approximateTerm 응답 JSON에서 최상위 RxCUI를 추출한다.
pub fn parse_rxnorm_rxcui(json: &serde_json::Value) -> Option<String> {
    json["approximateGroup"]["candidate"]
        .as_array()?
        .iter()
        .filter_map(|cand| cand["rxcui"].as_str())
        .map(str::trim)
        .find(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()))
        .map(str::to_string)
}

/// NLM RxNav related.json (tty=IN+MIN) 응답에서 정규화된 영문 성분명 목록을 추출한다.
pub fn parse_rxnorm_ingredients(json: &serde_json::Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let Some(groups) = json["relatedGroup"]["conceptGroup"].as_array() else {
        return out;
    };
    for group in groups {
        let Some(props) = group["conceptProperties"].as_array() else {
            continue;
        };
        for prop in props {
            let Some(name) = prop["name"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
                continue;
            };
            for part in name.split(['/', ',']) {
                let low = part.trim().to_lowercase();
                if low.len() >= 3 && !out.contains(&low) {
                    out.push(low);
                }
            }
            if out.len() >= 3 {
                return out;
            }
        }
    }
    out
}

/// NLM DailyMed SPL 목록 응답에서 첫 번째 공식 라벨 카드를 생성한다.
pub fn parse_dailymed_spl_summary(en: &str, json: &serde_json::Value) -> Option<LiteratureItem> {
    let first = json["data"].as_array()?.first()?;
    let setid = first["setid"].as_str().map(str::trim).filter(|s| !s.is_empty())?;
    let title = first["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("DailyMed Official Drug Label");
    let clean_title: String = title.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(LiteratureItem {
        drug: format!("{en} (DailyMed)"),
        role: "2순위 · FDA DailyMed".into(),
        status: "외부 공신력 문헌 ✓".into(),
        quote: format!("공식 미국 라벨: {}", clean_title.chars().take(260).collect::<String>()),
        source_label: format!("DailyMed ({en}) ↗"),
        url: format!("https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid={}", urlencoding::encode(setid)),
    })
}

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

/// 식약처 DUR API 응답 JSON에서 병용금기·노인주의·용량주의 근거 항목을 모두 추출한다(중복 제거, 항목당 최대 5건).
pub fn parse_mfds_dur_items(
    json: &serde_json::Value,
    drug_name: &str,
    partner: Option<&str>,
    kind_label: &str,
) -> Vec<LiteratureItem> {
    let Some(items) = json["body"]["items"].as_array() else {
        return Vec::new();
    };
    let partner_tokens = partner.map(partner_match_tokens).unwrap_or_default();
    let q_first = strip_korean_salts(drug_name)
        .split(|c: char| c.is_whitespace() || c == '(')
        .next()
        .unwrap_or(drug_name)
        .trim()
        .to_lowercase();

    let clean_q = strip_korean_salts(drug_name);
    let q = clean_q.split_whitespace().next().unwrap_or(drug_name).trim();
    let mut results: Vec<LiteratureItem> = Vec::new();
    let mut seen_quotes: Vec<String> = Vec::new();

    for item in items {
        if kind_label == "병용금기" {
            if partner_tokens.is_empty() {
                continue;
            }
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
        } else {
            let item_text = format!(
                "{} {}",
                item["ITEM_NAME"].as_str().unwrap_or(""),
                item["ITEM_INGR_NAME"].as_str().unwrap_or("")
            )
            .to_lowercase();
            if !q_first.is_empty() && !item_text.contains(&q_first) {
                continue;
            }
        }

        let item_name = item["ITEM_NAME"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(drug_name);
        let content = item["PROHBT_CONTENT"]
            .as_str()
            .or_else(|| item["REMARK"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("식약처 DUR 주의 항목 확인됨");
        let quote = if kind_label == "병용금기" {
            let mix_name = item["MIXTURE_INGR_KOR_NAME"]
                .as_str()
                .or_else(|| item["MIXTURE_ITEM_NAME"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(partner.unwrap_or("병용약"));
            format!("[{kind_label}] {item_name} + {mix_name}: {content}")
        } else {
            format!("[{kind_label}] {item_name}: {content}")
        };
        let clipped_quote: String = quote.chars().take(420).collect();
        if seen_quotes.iter().any(|existing| existing == &clipped_quote) {
            continue;
        }
        seen_quotes.push(clipped_quote.clone());
        results.push(LiteratureItem {
            drug: item_name.to_string(),
            role: "1순위 · 식약처 DUR 안전정보".into(),
            status: "실시간 확인됨 ✓".into(),
            quote: clipped_quote,
            source_label: format!("식약처 DUR · {kind_label} ↗"),
            url: format!("https://nedrug.mfds.go.kr/searchDrug?itemName={}", urlencoding::encode(q)),
        });
        if results.len() >= 5 {
            break;
        }
    }

    results
}

/// 이상반응 힌트에서 PubMed 검색용 영문 키워드를 추출하거나 핵심 ADR 한글 용어를 영문으로 매핑한다.
pub fn extract_reaction_pubmed_term(reaction_hint: Option<&str>) -> Option<String> {
    let raw = reaction_hint?.trim();
    if raw.is_empty() {
        return None;
    }
    let mut ascii_words: Vec<String> = Vec::new();
    for tok in raw.split(|c: char| !c.is_ascii_alphanumeric() && c != '-') {
        let trimmed = tok.trim_matches('-');
        if trimmed.is_empty() || trimmed.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }
        let low = trimmed.to_ascii_lowercase();
        if matches!(low.as_str(), "ctcae" | "sae" | "adr" | "grade" | "irr" | "sjs" | "ten" | "dress") {
            continue;
        }
        if low.len() >= 3 {
            ascii_words.push(trimmed.to_string());
        }
    }
    if !ascii_words.is_empty() {
        return Some(ascii_words.into_iter().take(3).collect::<Vec<_>>().join(" "));
    }
    let low = raw.to_lowercase();
    for (keys, en_term) in KO_ADR_TO_EN {
        if keys.iter().any(|k| low.contains(k)) {
            return Some((*en_term).to_string());
        }
    }
    None
}

/// 영문 성분명·상호작용 약물·이상반응 힌트로 PubMed 검색 쿼리 목록(1차 정밀 쿼리 → 폴백 쿼리)을 만든다.
pub fn build_pubmed_queries(
    en: &str,
    partner_en: Option<&str>,
    reaction_hint: Option<&str>,
) -> Vec<String> {
    let rx_clause = extract_reaction_pubmed_term(reaction_hint).map(|term| {
        if term.contains(' ') {
            format!("\"{term}\"[Title/Abstract]")
        } else {
            format!("{term}[Title/Abstract]")
        }
    });
    match (partner_en, rx_clause) {
        (Some(other), Some(rx)) => vec![
            format!("({en}[Title/Abstract]) AND ({other}[Title/Abstract]) AND ({rx})"),
            format!("({en}[Title/Abstract]) AND ({other}[Title/Abstract]) AND interaction"),
        ],
        (Some(other), None) => vec![format!(
            "({en}[Title/Abstract]) AND ({other}[Title/Abstract]) AND interaction"
        )],
        (None, Some(rx)) => vec![
            format!("({en}[Title/Abstract]) AND ({rx})"),
            format!("({en}[Title/Abstract]) AND adverse reaction"),
        ],
        (None, None) => vec![format!("({en}[Title/Abstract]) AND adverse reaction")],
    }
}

fn extract_year_from_pubdate(pubdate: &str) -> Option<&str> {
    let bytes = pubdate.as_bytes();
    for win in bytes.windows(4) {
        if win.iter().all(|b| b.is_ascii_digit()) {
            return std::str::from_utf8(win).ok();
        }
    }
    None
}

/// PubMed esummary JSON에서 최대 3건의 문헌 항목을 추출한다.
pub fn parse_pubmed_summaries(
    en: &str,
    pmids: &[String],
    summary: &serde_json::Value,
) -> Vec<LiteratureItem> {
    let mut items = Vec::new();
    for pmid in pmids.iter().take(3) {
        let entry = &summary["result"][pmid];
        let Some(title) = entry["title"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let source = entry["source"].as_str().map(str::trim).filter(|s| !s.is_empty());
        let year = entry["pubdate"].as_str().and_then(extract_year_from_pubdate);
        let quote = match (source, year) {
            (Some(src), Some(yr)) => format!("{title} ({src}, {yr})"),
            (Some(src), None) => format!("{title} ({src})"),
            (None, Some(yr)) => format!("{title} ({yr})"),
            (None, None) => title.to_string(),
        };
        items.push(LiteratureItem {
            drug: format!("{en} (PubMed)"),
            role: "3순위 · PubMed (NCBI)".into(),
            status: "학술 문헌".into(),
            quote,
            source_label: format!("PubMed {pmid} ↗"),
            url: format!("https://pubmed.ncbi.nlm.nih.gov/{pmid}/"),
        });
    }
    items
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

    #[test]
    fn resolves_english_generic_from_parens_salts_and_korean_fallback() {
        assert_eq!(
            resolve_english_generic("다잘렉스주", Some("다잘렉스주 100mg/5mL (Daratumumab · IV)")).as_deref(),
            Some("daratumumab")
        );
        assert_eq!(
            resolve_english_generic("Ceftriaxone sodium 2g IV", None).as_deref(),
            Some("ceftriaxone")
        );
        assert_eq!(
            resolve_english_generic("벨케이드주", Some("벨케이드주")).as_deref(),
            Some("bortezomib")
        );
        assert_eq!(resolve_english_generic("미지의신약정 10 mg", None), None);
    }

    #[test]
    fn builds_reaction_aware_pubmed_queries_with_fallback() {
        assert_eq!(
            extract_reaction_pubmed_term(Some("주입관련반응")).as_deref(),
            Some("infusion reaction")
        );
        assert_eq!(
            extract_reaction_pubmed_term(Some("CTCAE G2 발진")).as_deref(),
            Some("rash")
        );
        let queries = build_pubmed_queries("daratumumab", None, Some("주입관련반응"));
        assert_eq!(queries.len(), 2);
        assert!(queries[0].contains("\"infusion reaction\"[Title/Abstract]"));
        assert_eq!(queries[1], "(daratumumab[Title/Abstract]) AND adverse reaction");

        let pair_queries = build_pubmed_queries("rifampin", Some("warfarin"), Some("간독성"));
        assert_eq!(pair_queries.len(), 2);
        assert!(pair_queries[0].contains("hepatotoxicity[Title/Abstract]"));
        assert!(pair_queries[1].contains("interaction"));
    }

    #[test]
    fn parses_multiple_pubmed_summaries_with_journal_and_year() {
        let pmids = vec!["11111111".to_string(), "22222222".to_string()];
        let summary = serde_json::json!({
            "result": {
                "11111111": {
                    "title": "Daratumumab infusion reactions in practice.",
                    "source": "Blood",
                    "pubdate": "2024 Mar"
                },
                "22222222": {
                    "title": "Management of anti-CD38 reactions.",
                    "source": "J Clin Oncol",
                    "pubdate": ""
                }
            }
        });
        let items = parse_pubmed_summaries("daratumumab", &pmids, &summary);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].quote, "Daratumumab infusion reactions in practice. (Blood, 2024)");
        assert_eq!(items[0].source_label, "PubMed 11111111 ↗");
        assert_eq!(items[1].quote, "Management of anti-CD38 reactions. (J Clin Oncol)");
    }

    #[test]
    fn mfds_candidate_selection_prefers_exact_product_strength_form_and_company() {
        let json = serde_json::json!({
            "body": {
                "items": [
                    {
                        "ITEM_NAME": "한미아세트아미노펜서방정 650밀리그램",
                        "ENTP_NAME": "한미약품",
                        "seQesitm": "드물게 발진이 나타날 수 있습니다."
                    },
                    {
                        "ITEM_NAME": "유한아세트아미노펜정 500밀리그램",
                        "ENTP_NAME": "유한양행",
                        "seQesitm": "과민반응, 두드러기가 보고되었습니다."
                    }
                ]
            }
        });
        let (snippet, label) = parse_data_go_kr_adverse_for(&json, "유한아세트아미노펜정 500mg").unwrap();
        assert!(snippet.contains("두드러기"));
        assert_eq!(label.as_deref(), Some("유한아세트아미노펜정 500밀리그램 (유한양행)"));
    }

    #[test]
    fn mfds_candidate_selection_keeps_english_strength_and_form_in_match_target() {
        let json = serde_json::json!({
            "body": {
                "items": [
                    {
                        "ITEM_NAME": "크레스토정10밀리그램",
                        "ENTP_NAME": "한국아스트라제네카",
                        "seQesitm": "10mg 라벨"
                    },
                    {
                        "ITEM_NAME": "크레스토정20밀리그램",
                        "ENTP_NAME": "한국아스트라제네카",
                        "seQesitm": "20mg 라벨"
                    }
                ]
            }
        });
        let (snippet, label) =
            parse_data_go_kr_adverse_for(&json, "크레스토 Crestor 20mg tablet").unwrap();
        assert!(snippet.contains("20mg"));
        assert_eq!(label.as_deref(), Some("크레스토정20밀리그램 (한국아스트라제네카)"));
    }

    #[test]
    fn extracts_multi_ingredients_prioritizing_tramadol_and_matches_openfda_combination() {
        let ingredients = resolve_english_ingredients("합성진통서방정 세미 (acetaminophen/tramadol)", None);
        assert_eq!(ingredients, vec!["tramadol".to_string(), "acetaminophen".to_string()]);
        assert_eq!(
            resolve_english_generic("울트라셋 이알 세미 서방정", None).as_deref(),
            Some("tramadol")
        );
        assert_eq!(
            resolve_english_ingredients("울트라셋이알세미", Some("acetaminophen")),
            vec!["acetaminophen".to_string()]
        );

        let combo_label = serde_json::json!({
            "openfda": {
                "generic_name": ["ACETAMINOPHEN AND TRAMADOL HYDROCHLORIDE"]
            },
            "adverse_reactions": [
                "The most common adverse reactions were dizziness, nausea, vomiting and somnolence."
            ]
        });
        assert!(openfda_generic_matches_ingredient(&combo_label, "tramadol"));
        assert!(openfda_generic_matches_ingredient(&combo_label, "acetaminophen"));
        let picked = select_reaction_paragraph(&combo_label, Some("오심")).unwrap();
        assert!(picked.to_lowercase().contains("nausea"));

        let link_only = LiteratureItem {
            drug: "합성약".into(),
            role: "1순위".into(),
            status: "직접 링크 연결됨 (본문 미추출)".into(),
            quote: "".into(),
            source_label: "".into(),
            url: "".into(),
        };
        assert!(is_link_only_placeholder(&link_only));
    }

    #[test]
    fn mfds_candidate_selection_distinguishes_er_semi_variants() {
        let json = serde_json::json!({
            "body": {
                "items": [
                    {
                        "ITEM_NAME": "합성진통정",
                        "ENTP_NAME": "합성제약",
                        "seQesitm": "일반 정제 이상반응"
                    },
                    {
                        "ITEM_NAME": "합성진통이알세미서방정",
                        "ENTP_NAME": "합성제약",
                        "seQesitm": "서방 세미 정제 이상반응"
                    }
                ]
            }
        });
        let (plain_snip, _) = parse_data_go_kr_adverse_for(&json, "합성진통정").unwrap();
        assert!(plain_snip.contains("일반 정제"));
        let (semi_snip, _) = parse_data_go_kr_adverse_for(&json, "합성진통 ER SEMI 서방정").unwrap();
        assert!(semi_snip.contains("서방 세미"));
    }

    #[test]
    fn parses_rxnorm_dailymed_and_mfds_dur_responses() {
        let rx_approx = serde_json::json!({
            "approximateGroup": { "candidate": [{ "rxcui": "320864" }] }
        });
        assert_eq!(parse_rxnorm_rxcui(&rx_approx).as_deref(), Some("320864"));

        let rx_related = serde_json::json!({
            "relatedGroup": {
                "conceptGroup": [{
                    "conceptProperties": [{ "name": "rosuvastatin" }]
                }]
            }
        });
        assert_eq!(parse_rxnorm_ingredients(&rx_related), vec!["rosuvastatin".to_string()]);

        let dm = serde_json::json!({
            "data": [{ "setid": "abc-123", "title": "ROSUVASTATIN TABLET" }]
        });
        let dm_item = parse_dailymed_spl_summary("rosuvastatin", &dm).unwrap();
        assert_eq!(dm_item.role, "2순위 · FDA DailyMed");
        assert!(dm_item.url.contains("setid=abc-123"));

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
                    "ITEM_INGR_NAME": "졸피람",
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
    fn openfda_brand_match_requires_exact_brand_name() {
        let label = serde_json::json!({
            "openfda": { "brand_name": ["CRESTOR", "Crestor 10mg"] }
        });
        assert!(openfda_brand_matches(&label, "crestor"));
        assert!(!openfda_brand_matches(&label, "lipitor"));
        assert!(!openfda_brand_matches(&label, "crest"));
    }
}
