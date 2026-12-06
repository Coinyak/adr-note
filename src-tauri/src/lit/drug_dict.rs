use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DrugDictEntry {
    pub ko_name: String,
    #[serde(default)]
    pub en_brand: Option<String>,
    pub generic_en: String,
    #[serde(default)]
    pub ingredients: Vec<String>,
}

struct BuiltinDrugSeed {
    ko_name: &'static str,
    aliases: &'static [&'static str],
    en_brand: Option<&'static str>,
    generic_en: &'static str,
    ingredients: &'static [&'static str],
}

const BUILTIN_DRUG_DICT: &[BuiltinDrugSeed] = &[
    BuiltinDrugSeed {
        ko_name: "알피트주사",
        aliases: &["알피트", "alpit", "cimetropium"],
        en_brand: Some("alpit"),
        generic_en: "cimetropium bromide",
        ingredients: &["cimetropium bromide"],
    },
    BuiltinDrugSeed {
        ko_name: "아모프렐",
        aliases: &["아모프렐", "amoprel"],
        en_brand: Some("amoprel"),
        generic_en: "amlodipine",
        ingredients: &["amlodipine", "losartan", "chlorthalidone"],
    },
    BuiltinDrugSeed {
        ko_name: "크레스토",
        aliases: &["크레스토", "crestor", "로수바스타틴"],
        en_brand: Some("crestor"),
        generic_en: "rosuvastatin",
        ingredients: &["rosuvastatin"],
    },
    BuiltinDrugSeed {
        ko_name: "리피토",
        aliases: &["리피토", "lipitor", "아토르바스타틴"],
        en_brand: Some("lipitor"),
        generic_en: "atorvastatin",
        ingredients: &["atorvastatin"],
    },
    BuiltinDrugSeed {
        ko_name: "리바로",
        aliases: &["리바로", "livalo", "피타바스타틴"],
        en_brand: Some("livalo"),
        generic_en: "pitavastatin",
        ingredients: &["pitavastatin"],
    },
    BuiltinDrugSeed {
        ko_name: "코자",
        aliases: &["코자", "cozaar", "로사르탄"],
        en_brand: Some("cozaar"),
        generic_en: "losartan",
        ingredients: &["losartan"],
    },
    BuiltinDrugSeed {
        ko_name: "트윈스타",
        aliases: &["트윈스타", "twynsta"],
        en_brand: Some("twynsta"),
        generic_en: "telmisartan",
        ingredients: &["telmisartan", "amlodipine"],
    },
    BuiltinDrugSeed {
        ko_name: "세비카",
        aliases: &["세비카", "sevikar"],
        en_brand: Some("sevikar"),
        generic_en: "olmesartan",
        ingredients: &["olmesartan", "amlodipine"],
    },
    BuiltinDrugSeed {
        ko_name: "프로포폴",
        aliases: &["프로포폴", "propofol", "포폴"],
        en_brand: Some("propofol"),
        generic_en: "propofol",
        ingredients: &["propofol"],
    },
    BuiltinDrugSeed {
        ko_name: "미다졸람",
        aliases: &["미다졸람", "midazolam", "도미컴", "dormicum"],
        en_brand: Some("dormicum"),
        generic_en: "midazolam",
        ingredients: &["midazolam"],
    },
    BuiltinDrugSeed {
        ko_name: "펜타닐",
        aliases: &["펜타닐", "fentanyl"],
        en_brand: None,
        generic_en: "fentanyl",
        ingredients: &["fentanyl"],
    },
    BuiltinDrugSeed {
        ko_name: "모르핀",
        aliases: &["모르핀", "morphine"],
        en_brand: None,
        generic_en: "morphine",
        ingredients: &["morphine"],
    },
    BuiltinDrugSeed {
        ko_name: "로수젯",
        aliases: &["로수젯", "rosuzet"],
        en_brand: Some("rosuzet"),
        generic_en: "rosuvastatin",
        ingredients: &["rosuvastatin", "ezetimibe"],
    },
    BuiltinDrugSeed {
        ko_name: "아토젯",
        aliases: &["아토젯", "atozet"],
        en_brand: Some("atozet"),
        generic_en: "atorvastatin",
        ingredients: &["atorvastatin", "ezetimibe"],
    },
    BuiltinDrugSeed {
        ko_name: "디오반",
        aliases: &["디오반", "발사르탄", "diovan", "valsartan"],
        en_brand: Some("diovan"),
        generic_en: "valsartan",
        ingredients: &["valsartan"],
    },
    BuiltinDrugSeed {
        ko_name: "미카르디스",
        aliases: &["미카르디스", "텔미사르탄", "micardis", "telmisartan"],
        en_brand: Some("micardis"),
        generic_en: "telmisartan",
        ingredients: &["telmisartan"],
    },
    BuiltinDrugSeed {
        ko_name: "올메텍",
        aliases: &["올메텍", "올메사르탄", "olmetec", "olmesartan"],
        en_brand: Some("olmetec"),
        generic_en: "olmesartan",
        ingredients: &["olmesartan"],
    },
];

static CUSTOM_DRUG_DICT_CACHE: OnceLock<Vec<DrugDictEntry>> = OnceLock::new();

pub fn load_custom_drug_dict_from_path(path: &Path) -> Vec<DrugDictEntry> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(entries) = serde_json::from_str::<Vec<DrugDictEntry>>(&raw) else {
        return Vec::new();
    };
    entries
        .into_iter()
        .filter(|e| !e.ko_name.trim().is_empty() && !e.generic_en.trim().is_empty())
        .map(|mut e| {
            e.ko_name = e.ko_name.trim().to_string();
            e.generic_en = e.generic_en.trim().to_lowercase();
            if e.ingredients.is_empty() {
                e.ingredients.push(e.generic_en.clone());
            } else {
                e.ingredients = e
                    .ingredients
                    .into_iter()
                    .map(|s| s.trim().to_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            e
        })
        .collect()
}

fn custom_drug_dict() -> &'static [DrugDictEntry] {
    CUSTOM_DRUG_DICT_CACHE.get_or_init(|| {
        let candidate = Path::new(".adr-note/drug-dict.json");
        load_custom_drug_dict_from_path(candidate)
    })
}

fn matches_alias(low_query: &str, alias: &str) -> bool {
    let key = alias.trim().to_lowercase();
    if key.is_empty() {
        return false;
    }
    if key.is_ascii() {
        low_query
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|tok| tok == key)
            || (key.contains(' ') && low_query.contains(&key))
    } else {
        low_query.contains(&key)
    }
}

pub fn lookup_local_drug_with_custom(
    query: &str,
    custom_entries: &[DrugDictEntry],
) -> Option<DrugDictEntry> {
    let low = query.trim().to_lowercase();
    if low.is_empty() {
        return None;
    }

    for entry in custom_entries {
        let matches_ko = matches_alias(&low, &entry.ko_name);
        let matches_brand = entry
            .en_brand
            .as_deref()
            .is_some_and(|brand| matches_alias(&low, brand));
        let matches_generic = matches_alias(&low, &entry.generic_en);
        if matches_ko || matches_brand || matches_generic {
            return Some(entry.clone());
        }
    }

    for seed in BUILTIN_DRUG_DICT {
        if seed.aliases.iter().any(|alias| matches_alias(&low, alias)) {
            return Some(DrugDictEntry {
                ko_name: seed.ko_name.to_string(),
                en_brand: seed.en_brand.map(str::to_string),
                generic_en: seed.generic_en.to_string(),
                ingredients: seed.ingredients.iter().map(|s| (*s).to_string()).collect(),
            });
        }
    }

    None
}

/// 내장 국내 의약품 사전과 선택적 `.adr-note/drug-dict.json` 확장 사전에서 약품 정규화 정보를 찾는다.
pub fn lookup_local_drug(query: &str) -> Option<DrugDictEntry> {
    lookup_local_drug_with_custom(query, custom_drug_dict())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_alpit_and_amoprel_from_builtin_local_dict() {
        let alpit = lookup_local_drug_with_custom("Alpit 5mg IV", &[]).unwrap();
        assert_eq!(alpit.ko_name, "알피트주사");
        assert_eq!(alpit.generic_en, "cimetropium bromide");
        assert_eq!(alpit.ingredients, vec!["cimetropium bromide"]);

        let amoprel = lookup_local_drug_with_custom("Amoprel 1.67/16.67/4.17mg", &[]).unwrap();
        assert_eq!(amoprel.ko_name, "아모프렐");
        assert_eq!(
            amoprel.ingredients,
            vec!["amlodipine", "losartan", "chlorthalidone"]
        );
    }

    #[test]
    fn custom_dictionary_overrides_builtin_and_handles_missing_file() {
        let custom = vec![DrugDictEntry {
            ko_name: "합성신약정".into(),
            en_brand: Some("synthdrug".into()),
            generic_en: "synthestatin".into(),
            ingredients: vec!["synthestatin".into()],
        }];
        let hit = lookup_local_drug_with_custom("Synthdrug 10mg PO", &custom).unwrap();
        assert_eq!(hit.ko_name, "합성신약정");
        assert_eq!(hit.generic_en, "synthestatin");

        let empty = load_custom_drug_dict_from_path(Path::new("non-existent-drug-dict-12345.json"));
        assert!(empty.is_empty());
    }
}
