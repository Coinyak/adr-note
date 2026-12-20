use super::AdrStorage;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

type WorkspaceLockMap = Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>;

static INITIALIZED_FILE_ROOTS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
static INITIALIZED_DB_PATHS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
static WORKSPACE_FILE_LOCKS: OnceLock<WorkspaceLockMap> = OnceLock::new();
pub(crate) static WORKSPACE_DB_LOCKS: OnceLock<WorkspaceLockMap> = OnceLock::new();
static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

fn initialized_file_roots() -> &'static Mutex<HashSet<PathBuf>> {
    INITIALIZED_FILE_ROOTS.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) fn initialized_db_paths() -> &'static Mutex<HashSet<PathBuf>> {
    INITIALIZED_DB_PATHS.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) fn workspace_lock(map_cell: &OnceLock<WorkspaceLockMap>, key: &Path) -> Arc<Mutex<()>> {
    let map = map_cell.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    Arc::clone(
        guard
            .entry(key.to_path_buf())
            .or_insert_with(|| Arc::new(Mutex::new(()))),
    )
}

fn workspace_paths(workspace_root: &Path) -> WorkspacePaths {
    let dot_dir = workspace_root.join(".adr-note");
    let wiki_dir = dot_dir.join("wiki");
    WorkspacePaths {
        root: workspace_root.to_path_buf(),
        dot_dir: dot_dir.clone(),
        db_path: dot_dir.join("adr-note.sqlite"),
        style_rules_path: dot_dir.join("style_rules.md"),
        path_b_path: dot_dir.join("path_b_cases.json"),
        dict_path: dot_dir.join("dictionary.json"),
        wiki_index_path: wiki_dir.join("index.md"),
    }
}

fn fast_files_ready(paths: &WorkspacePaths, root_key: &Path) -> bool {
    let in_cache = initialized_file_roots()
        .lock()
        .map(|set| set.contains(root_key))
        .unwrap_or(false);
    in_cache
        && paths.dot_dir.exists()
        && paths.style_rules_path.exists()
        && paths.path_b_path.exists()
        && paths.dict_path.exists()
        && paths.wiki_index_path.exists()
}

fn ensure_default_file_atomic(path: &Path, content: &str) -> Result<(), String> {
    if path.exists() {
        return Ok(());
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("default");
    let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_file_name(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));
    fs::write(&tmp, content).map_err(|e| e.to_string())?;
    let publish_res = match fs::hard_link(&tmp, path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == ErrorKind::AlreadyExists => Ok(()),
        Err(err) => {
            if path.exists() {
                Ok(())
            } else {
                fs::rename(&tmp, path).map_err(|rename_err| format!("{err}; {rename_err}"))
            }
        }
    };
    let _ = fs::remove_file(&tmp);
    publish_res
}

pub(crate) fn ensure_workspace_files(workspace_root: &Path) -> Result<WorkspacePaths, String> {
    let paths = workspace_paths(workspace_root);
    let root_key = workspace_root.to_path_buf();
    if fast_files_ready(&paths, &root_key) {
        return Ok(paths);
    }

    let file_lock = workspace_lock(&WORKSPACE_FILE_LOCKS, workspace_root);
    let _guard = file_lock.lock().unwrap_or_else(|e| e.into_inner());
    if fast_files_ready(&paths, &root_key) {
        return Ok(paths);
    }

    let wiki_dir = paths.dot_dir.join("wiki");
    let pages_dir = wiki_dir.join("pages");
    let sources_dir = wiki_dir.join("sources");
    fs::create_dir_all(&pages_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&sources_dir).map_err(|e| e.to_string())?;

    ensure_default_file_atomic(&paths.style_rules_path, "# ADR Note 자유 작성 규칙\n")?;
    ensure_default_file_atomic(&paths.path_b_path, "[]")?;
    ensure_default_file_atomic(
        &paths.dict_path,
        "[\"추적보고\",\"재투여\",\"전처치\",\"탈감작\"]",
    )?;
    ensure_default_file_atomic(
        &paths.wiki_index_path,
        "# ADR Note LLM Wiki 인덱스\n\n등록된 원내 SOP · 임상지침 요약 목차입니다.\n",
    )?;

    if let Ok(mut set) = initialized_file_roots().lock() {
        set.insert(root_key);
    }
    Ok(paths)
}

pub(crate) fn schema_is_ready(conn: &Connection) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(
            "SELECT
                 COALESCE(SUM(CASE WHEN name IN (
                     'cases', 'literature_cache', 'meddra_llt',
                     'emr_sources', 'emr_spans', 'emr_span_annotations', 'emr_spans_fts', 'emr_curation_state'
                 ) THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN name = 'meddra_fts' THEN 1 ELSE 0 END), 0)
             FROM sqlite_master
             WHERE type = 'table'",
        )
        .map_err(|e| e.to_string())?;
    let (required_count, legacy_fts_count): (i64, i64) = stmt
        .query_row([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?;
    if required_count != 8 || legacy_fts_count != 0 {
        return Ok(false);
    }
    let mut col_stmt = conn
        .prepare("PRAGMA table_info(emr_spans)")
        .map_err(|e| e.to_string())?;
    let cols = col_stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    for name in cols {
        if name.map_err(|e| e.to_string())? == "starts_doc" {
            return Ok(true);
        }
    }
    Ok(false)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePaths {
    pub root: PathBuf,
    pub dot_dir: PathBuf,
    pub db_path: PathBuf,
    pub style_rules_path: PathBuf,
    pub path_b_path: PathBuf,
    pub dict_path: PathBuf,
    pub wiki_index_path: PathBuf,
}

impl AdrStorage {
    pub fn save_style_rules_md(&self, content: &str) -> Result<(), String> {
        fs::write(&self.paths.style_rules_path, content).map_err(|e| e.to_string())
    }

    pub fn read_style_rules_md(&self) -> Result<String, String> {
        fs::read_to_string(&self.paths.style_rules_path).map_err(|e| e.to_string())
    }

    pub fn save_dictionary_json(&self, content: &str) -> Result<(), String> {
        fs::write(&self.paths.dict_path, content).map_err(|e| e.to_string())
    }

    pub fn read_dictionary_json(&self) -> Result<String, String> {
        fs::read_to_string(&self.paths.dict_path).map_err(|e| e.to_string())
    }

    pub fn save_path_b_json(&self, content: &str) -> Result<(), String> {
        fs::write(&self.paths.path_b_path, content).map_err(|e| e.to_string())
    }

    pub fn read_path_b_json(&self) -> Result<String, String> {
        fs::read_to_string(&self.paths.path_b_path).map_err(|e| e.to_string())
    }

    pub fn save_wiki_refs_json(&self, content: &str) -> Result<(), String> {
        let refs_path = self.paths.dot_dir.join("wiki").join("refs.json");
        fs::write(&refs_path, content).map_err(|e| e.to_string())?;
        if let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(content) {
            let mut idx = String::from("# ADR Note LLM Wiki 인덱스\n\n");
            for it in items {
                let name = it["name"].as_str().unwrap_or("");
                let role = it["role"].as_str().unwrap_or("");
                let summary = it["summary"].as_str().unwrap_or("");
                idx.push_str(&format!("- **[{role}] {name}**: {summary}\n"));
            }
            fs::write(&self.paths.wiki_index_path, idx).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn read_wiki_refs_json(&self) -> Result<String, String> {
        let refs_path = self.paths.dot_dir.join("wiki").join("refs.json");
        if !refs_path.exists() {
            return Ok(String::new());
        }
        fs::read_to_string(&refs_path).map_err(|e| e.to_string())
    }

    pub fn save_settings_json(&self, content: &str) -> Result<(), String> {
        let settings_path = self.paths.dot_dir.join("settings.json");
        fs::write(&settings_path, content).map_err(|e| e.to_string())
    }

    pub fn read_settings_json(&self) -> Result<String, String> {
        let settings_path = self.paths.dot_dir.join("settings.json");
        if !settings_path.exists() {
            return Ok(String::new());
        }
        fs::read_to_string(&settings_path).map_err(|e| e.to_string())
    }

    pub fn read_style_rules_md_at(workspace_root: &Path) -> Result<String, String> {
        let paths = ensure_workspace_files(workspace_root)?;
        fs::read_to_string(&paths.style_rules_path).map_err(|e| e.to_string())
    }

    pub fn read_dictionary_json_at(workspace_root: &Path) -> Result<String, String> {
        let paths = ensure_workspace_files(workspace_root)?;
        fs::read_to_string(&paths.dict_path).map_err(|e| e.to_string())
    }

    pub fn read_path_b_json_at(workspace_root: &Path) -> Result<String, String> {
        let paths = ensure_workspace_files(workspace_root)?;
        fs::read_to_string(&paths.path_b_path).map_err(|e| e.to_string())
    }

    pub fn read_wiki_refs_json_at(workspace_root: &Path) -> Result<String, String> {
        let paths = ensure_workspace_files(workspace_root)?;
        let refs_path = paths.dot_dir.join("wiki").join("refs.json");
        if !refs_path.exists() {
            return Ok(String::new());
        }
        fs::read_to_string(&refs_path).map_err(|e| e.to_string())
    }

    pub fn read_settings_json_at(workspace_root: &Path) -> Result<String, String> {
        let paths = ensure_workspace_files(workspace_root)?;
        let settings_path = paths.dot_dir.join("settings.json");
        if !settings_path.exists() {
            return Ok(String::new());
        }
        fs::read_to_string(&settings_path).map_err(|e| e.to_string())
    }

}
