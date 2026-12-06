use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::SystemTime;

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

struct CachedDrugDict {
    path: PathBuf,
    modified: Option<SystemTime>,
    len: Option<u64>,
    entries: Vec<DrugDictEntry>,
}

static WORKSPACE_ROOT: RwLock<Option<PathBuf>> = RwLock::new(None);
static CUSTOM_DRUG_DICT_CACHE: RwLock<Option<CachedDrugDict>> = RwLock::new(None);

/// 실행 중 작업 공간이 바뀌면 확장 사전 경로와 캐시를 함께 갱신한다.
pub fn set_workspace_root(path: &Path) {
    let Ok(mut guard) = WORKSPACE_ROOT.write() else {
        return;
    };
    if guard.as_deref() == Some(path) {
        return;
    }
    *guard = Some(path.to_path_buf());
    if let Ok(mut cache) = CUSTOM_DRUG_DICT_CACHE.write() {
        *cache = None;
    }
}

#[cfg(test)]
fn clear_workspace_state() {
    if let Ok(mut guard) = WORKSPACE_ROOT.write() {
        *guard = None;
    }
    if let Ok(mut cache) = CUSTOM_DRUG_DICT_CACHE.write() {
        *cache = None;
    }
}

#[cfg(test)]
struct WorkspaceStateGuard;

#[cfg(test)]
impl Drop for WorkspaceStateGuard {
    fn drop(&mut self) {
        clear_workspace_state();
    }
}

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

fn custom_dict_path() -> PathBuf {
    WORKSPACE_ROOT
        .read()
        .ok()
        .and_then(|guard| guard.clone())
        .map(|root| root.join(".adr-note").join("drug-dict.json"))
        .unwrap_or_else(|| PathBuf::from(".adr-note").join("drug-dict.json"))
}

fn custom_drug_dict() -> Vec<DrugDictEntry> {
    let path = custom_dict_path();
    let metadata = fs::metadata(&path).ok();
    let modified = metadata.as_ref().and_then(|meta| meta.modified().ok());
    let len = metadata.as_ref().map(|meta| meta.len());
    if let Ok(guard) = CUSTOM_DRUG_DICT_CACHE.read() {
        if let Some(cached) = guard.as_ref() {
            if cached.path == path && cached.modified == modified && cached.len == len {
                return cached.entries.clone();
            }
        }
    }
    let entries = load_custom_drug_dict_from_path(&path);
    if let Ok(mut guard) = CUSTOM_DRUG_DICT_CACHE.write() {
        *guard = Some(CachedDrugDict {
            path,
            modified,
            len,
            entries: entries.clone(),
        });
    }
    entries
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

fn entry_aliases(entry: &DrugDictEntry) -> impl Iterator<Item = &str> {
    std::iter::once(entry.ko_name.as_str())
        .chain(entry.en_brand.as_deref())
        .chain(std::iter::once(entry.generic_en.as_str()))
}

fn best_custom_match(low_query: &str, entries: &[DrugDictEntry]) -> Option<(usize, usize)> {
    let mut best: Option<(usize, usize)> = None;
    for (index, entry) in entries.iter().enumerate() {
        for alias in entry_aliases(entry) {
            if matches_alias(low_query, alias) {
                let alias_len = alias.trim().chars().count();
                if best.is_none_or(|(best_len, _)| alias_len > best_len) {
                    best = Some((alias_len, index));
                }
            }
        }
    }
    best
}

fn best_builtin_match(low_query: &str) -> Option<(usize, &'static BuiltinDrugSeed)> {
    let mut best: Option<(usize, &'static BuiltinDrugSeed)> = None;
    for seed in BUILTIN_DRUG_DICT {
        for alias in seed.aliases {
            if matches_alias(low_query, alias) {
                let alias_len = alias.trim().chars().count();
                if best.is_none_or(|(best_len, _)| alias_len > best_len) {
                    best = Some((alias_len, seed));
                }
            }
        }
    }
    best
}

fn entry_from_seed(seed: &BuiltinDrugSeed) -> DrugDictEntry {
    DrugDictEntry {
        ko_name: seed.ko_name.to_string(),
        en_brand: seed.en_brand.map(str::to_string),
        generic_en: seed.generic_en.to_string(),
        ingredients: seed.ingredients.iter().map(|s| (*s).to_string()).collect(),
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

    let custom = best_custom_match(&low, custom_entries);
    let builtin = best_builtin_match(&low);

    match (custom, builtin) {
        (Some((custom_len, _)), Some((builtin_len, seed))) if builtin_len > custom_len => {
            Some(entry_from_seed(seed))
        }
        (Some((_, index)), _) => Some(custom_entries[index].clone()),
        (None, Some((_, seed))) => Some(entry_from_seed(seed)),
        (None, None) => None,
    }
}

/// 내장 국내 의약품 사전과 작업 공간의 선택적 `.adr-note/drug-dict.json` 확장 사전에서 약품 정규화 정보를 찾는다.
pub fn lookup_local_drug(query: &str) -> Option<DrugDictEntry> {
    let entries = custom_drug_dict();
    lookup_local_drug_with_custom(query, &entries)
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

    #[test]
    fn prefers_the_longest_matching_alias() {
        let custom = vec![
            DrugDictEntry {
                ko_name: "신약".into(),
                en_brand: None,
                generic_en: "shortalias".into(),
                ingredients: vec!["shortalias".into()],
            },
            DrugDictEntry {
                ko_name: "합성신약정".into(),
                en_brand: Some("synthlong".into()),
                generic_en: "longalias".into(),
                ingredients: vec!["longalias".into()],
            },
        ];
        let hit = lookup_local_drug_with_custom("합성신약정 10mg", &custom).unwrap();
        assert_eq!(hit.ko_name, "합성신약정");
        assert_eq!(hit.generic_en, "longalias");
    }

    #[test]
    fn prefers_the_longer_alias_across_custom_and_builtin_dictionaries() {
        let custom = vec![DrugDictEntry {
            ko_name: "스타틴".into(),
            en_brand: None,
            generic_en: "customstatin".into(),
            ingredients: vec!["customstatin".into()],
        }];
        let hit = lookup_local_drug_with_custom("로수바스타틴정 10mg", &custom).unwrap();
        assert_eq!(hit.ko_name, "크레스토");
        assert_eq!(hit.generic_en, "rosuvastatin");
    }

    #[test]
    fn resolves_workspace_scoped_dictionary_and_refreshes_on_mtime_change() {
        clear_workspace_state();
        let _guard = WorkspaceStateGuard;
        let root = std::env::temp_dir().join(format!("adr-dict-test-{}", std::process::id()));
        let dot_dir = root.join(".adr-note");
        let _ = fs::create_dir_all(&dot_dir);
        let dict_path = dot_dir.join("drug-dict.json");
        let write_entries = |generic: &str| {
            let entries = vec![DrugDictEntry {
                ko_name: "합성확장정".into(),
                en_brand: None,
                generic_en: generic.into(),
                ingredients: vec![generic.into()],
            }];
            fs::write(&dict_path, serde_json::to_string(&entries).unwrap()).unwrap();
        };
        write_entries("firstingredient");
        set_workspace_root(&root);
        assert_eq!(
            lookup_local_drug("합성확장정").unwrap().generic_en,
            "firstingredient"
        );
        std::thread::sleep(std::time::Duration::from_millis(1100));
        write_entries("secondingredient");
        assert_eq!(
            lookup_local_drug("합성확장정").unwrap().generic_en,
            "secondingredient"
        );
        clear_workspace_state();
        let _ = fs::remove_dir_all(&root);
    }
}
