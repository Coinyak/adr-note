use crate::clinical::meddra::MeddraLltEntry;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

static INITIALIZED_FILE_ROOTS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
static INITIALIZED_DB_PATHS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
static WORKSPACE_FILE_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
static WORKSPACE_DB_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

fn initialized_file_roots() -> &'static Mutex<HashSet<PathBuf>> {
    INITIALIZED_FILE_ROOTS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn initialized_db_paths() -> &'static Mutex<HashSet<PathBuf>> {
    INITIALIZED_DB_PATHS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn workspace_lock(
    map_cell: &OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>>,
    key: &Path,
) -> Arc<Mutex<()>> {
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

fn ensure_workspace_files(workspace_root: &Path) -> Result<WorkspacePaths, String> {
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

fn schema_is_ready(conn: &Connection) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(
            "SELECT
                 COALESCE(SUM(CASE WHEN name IN ('cases', 'causality_pairs', 'literature_cache', 'meddra_llt') THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN name = 'meddra_fts' THEN 1 ELSE 0 END), 0)
             FROM sqlite_master
             WHERE type = 'table'",
        )
        .map_err(|e| e.to_string())?;
    let (required_count, legacy_fts_count): (i64, i64) = stmt
        .query_row([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?;
    Ok(required_count == 4 && legacy_fts_count == 0)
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct MeddraStatus {
    pub ko_count: usize,
    pub en_count: usize,
    pub total_count: usize,
}

pub struct AdrStorage {
    pub paths: WorkspacePaths,
    conn: Connection,
}

impl AdrStorage {
    pub fn open(workspace_root: &Path) -> Result<Self, String> {
        let paths = ensure_workspace_files(workspace_root)?;
        let db_non_empty = fs::metadata(&paths.db_path)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false);
        let fast_cached = db_non_empty
            && initialized_db_paths()
                .lock()
                .map(|set| set.contains(&paths.db_path))
                .unwrap_or(false);
        if fast_cached {
            let conn = Connection::open(&paths.db_path).map_err(|e| e.to_string())?;
            conn.busy_timeout(std::time::Duration::from_secs(5))
                .map_err(|e| e.to_string())?;
            if matches!(schema_is_ready(&conn), Ok(true)) {
                return Ok(Self { paths, conn });
            }
            drop(conn);
            if let Ok(mut set) = initialized_db_paths().lock() {
                set.remove(&paths.db_path);
            }
        }

        let db_lock = workspace_lock(&WORKSPACE_DB_LOCKS, &paths.db_path);
        let _guard = db_lock.lock().unwrap_or_else(|e| e.into_inner());

        let conn = Connection::open(&paths.db_path).map_err(|e| e.to_string())?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        let db_non_empty = fs::metadata(&paths.db_path)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false);
        let cached = db_non_empty
            && initialized_db_paths()
                .lock()
                .map(|set| set.contains(&paths.db_path))
                .unwrap_or(false);
        let needs_init = !cached || !schema_is_ready(&conn)?;
        if needs_init {
            conn.execute_batch(
                "
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS cases (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS causality_pairs (
                    case_id TEXT NOT NULL,
                    drug_name TEXT NOT NULL,
                    adr_term TEXT NOT NULL,
                    who_grade TEXT NOT NULL,
                    kor_score INTEGER NOT NULL,
                    naranjo_score INTEGER NOT NULL,
                    PRIMARY KEY (case_id, drug_name, adr_term)
                );
                CREATE TABLE IF NOT EXISTS literature_cache (
                    cache_key TEXT PRIMARY KEY,
                    url TEXT NOT NULL,
                    excerpt TEXT NOT NULL,
                    fetched_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS meddra_llt (
                    code TEXT NOT NULL,
                    term TEXT NOT NULL,
                    pt_code TEXT NOT NULL,
                    lang TEXT NOT NULL,
                    PRIMARY KEY (code, lang)
                );
                DROP TABLE IF EXISTS meddra_fts;
                ",
            )
            .map_err(|e| e.to_string())?;
            if let Ok(mut set) = initialized_db_paths().lock() {
                set.insert(paths.db_path.clone());
            }
        }

        Ok(Self { paths, conn })
    }

    pub fn save_case_json(&self, id: &str, title: &str, updated_at: &str, payload_json: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO cases (id, title, updated_at, payload_json)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(id) DO UPDATE SET title=excluded.title, updated_at=excluded.updated_at, payload_json=excluded.payload_json",
                params![id, title, updated_at, payload_json],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_cases_json(&self) -> Result<Vec<String>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT payload_json FROM cases ORDER BY updated_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn delete_case(&self, id: &str) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM causality_pairs WHERE case_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM cases WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    fn insert_meddra_batch(tx: &rusqlite::Transaction<'_>, entries: &[MeddraLltEntry]) -> Result<usize, String> {
        let mut seen = HashSet::with_capacity(entries.len());
        for e in entries {
            tx.execute(
                "INSERT OR REPLACE INTO meddra_llt (code, term, pt_code, lang) VALUES (?1, ?2, ?3, ?4)",
                params![e.code, e.term, e.pt_code, e.lang],
            )
            .map_err(|err| err.to_string())?;
            seen.insert((e.code.as_str(), e.lang.as_str()));
        }
        Ok(seen.len())
    }

    pub fn import_meddra_entries(&mut self, entries: &[MeddraLltEntry]) -> Result<usize, String> {
        let mut langs: Vec<String> = Vec::new();
        for e in entries {
            if !langs.contains(&e.lang) {
                langs.push(e.lang.clone());
            }
        }
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        for lang in &langs {
            tx.execute("DELETE FROM meddra_llt WHERE lang = ?1", params![lang])
                .map_err(|err| err.to_string())?;
        }
        let count = Self::insert_meddra_batch(&tx, entries)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn replace_meddra_for_lang(&mut self, lang: &str, entries: &[MeddraLltEntry]) -> Result<usize, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM meddra_llt WHERE lang = ?1", params![lang])
            .map_err(|err| err.to_string())?;
        let count = Self::insert_meddra_batch(&tx, entries)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn search_meddra(&self, query: &str, limit: usize) -> Result<Vec<MeddraLltEntry>, String> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let escape_like = |value: &str| {
            value
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        };
        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<MeddraLltEntry> {
            Ok(MeddraLltEntry {
                code: r.get(0)?,
                term: r.get(1)?,
                pt_code: r.get(2)?,
                currency: "Y".into(),
                lang: r.get(3)?,
            })
        };
        let escaped = escape_like(q);
        let like_pattern = format!("%{escaped}%");
        let prefix_pattern = format!("{escaped}%");
        let mut stmt = self
            .conn
            .prepare(
                "SELECT code, term, pt_code, lang FROM meddra_llt
                 WHERE term LIKE ?3 ESCAPE '\\' OR code LIKE ?3 ESCAPE '\\'
                 ORDER BY CASE
                     WHEN lower(term) = lower(?1) OR code = ?1 THEN 0
                     WHEN term LIKE ?2 ESCAPE '\\' THEN 1
                     ELSE 2
                 END, length(term) ASC, term ASC
                 LIMIT ?4",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![q, prefix_pattern, like_pattern, limit as i64], map_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        if out.is_empty() {
            let tokens: Vec<&str> = q
                .split_whitespace()
                .filter(|token| token.chars().count() >= 2)
                .take(5)
                .collect();
            if tokens.len() >= 2 {
                let conditions = (1..=tokens.len())
                    .map(|idx| format!("term LIKE ?{idx} ESCAPE '\\'"))
                    .collect::<Vec<_>>()
                    .join(" AND ");
                let limit_param = tokens.len() + 1;
                let sql = format!(
                    "SELECT code, term, pt_code, lang FROM meddra_llt
                     WHERE {conditions}
                     ORDER BY length(term) ASC, term ASC
                     LIMIT ?{limit_param}"
                );
                let mut sql_values: Vec<rusqlite::types::Value> = tokens
                    .iter()
                    .map(|token| rusqlite::types::Value::Text(format!("%{}%", escape_like(token))))
                    .collect();
                sql_values.push(rusqlite::types::Value::Integer(limit as i64));
                let mut fallback_stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
                let fallback_rows = fallback_stmt
                    .query_map(rusqlite::params_from_iter(sql_values), map_row)
                    .map_err(|e| e.to_string())?;
                for row in fallback_rows {
                    out.push(row.map_err(|e| e.to_string())?);
                }
            }
        }
        if out.is_empty() {
            let compact: String = q.chars().filter(|ch| !ch.is_whitespace()).collect();
            if compact.chars().count() >= 2 {
                let compact_escaped = escape_like(&compact);
                let compact_like = format!("%{compact_escaped}%");
                let compact_prefix = format!("{compact_escaped}%");
                let mut compact_stmt = self
                    .conn
                    .prepare(
                        "SELECT code, term, pt_code, lang FROM meddra_llt
                         WHERE replace(term, ' ', '') LIKE ?3 ESCAPE '\\'
                         ORDER BY CASE
                             WHEN replace(lower(term), ' ', '') = lower(?1) THEN 0
                             WHEN replace(term, ' ', '') LIKE ?2 ESCAPE '\\' THEN 1
                             ELSE 2
                         END, length(term) ASC, term ASC
                         LIMIT ?4",
                    )
                    .map_err(|e| e.to_string())?;
                let compact_rows = compact_stmt
                    .query_map(
                        params![compact, compact_prefix, compact_like, limit as i64],
                        map_row,
                    )
                    .map_err(|e| e.to_string())?;
                for row in compact_rows {
                    out.push(row.map_err(|e| e.to_string())?);
                }
            }
        }
        Ok(out)
    }

    pub fn get_meddra_status(&self) -> Result<MeddraStatus, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT lang, COUNT(*) FROM meddra_llt GROUP BY lang")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut status = MeddraStatus::default();
        for row in rows {
            let (lang, cnt) = row.map_err(|e| e.to_string())?;
            let count = usize::try_from(cnt).unwrap_or_default();
            if lang.eq_ignore_ascii_case("ko") {
                status.ko_count = status.ko_count.saturating_add(count);
            } else if lang.eq_ignore_ascii_case("en") {
                status.en_count = status.en_count.saturating_add(count);
            }
            status.total_count = status.total_count.saturating_add(count);
        }
        Ok(status)
    }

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

    pub fn upsert_literature_cache(&self, key: &str, url: &str, excerpt: &str, fetched_at: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO literature_cache (cache_key, url, excerpt, fetched_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(cache_key) DO UPDATE SET url=excluded.url, excerpt=excluded.excerpt, fetched_at=excluded.fetched_at",
                params![key, url, excerpt, fetched_at],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_literature_cache(&self, key: &str) -> Result<Option<(String, String, String)>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT url, excerpt, fetched_at FROM literature_cache WHERE cache_key = ?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![key]).map_err(|e| e.to_string())?;
        if let Some(r) = rows.next().map_err(|e| e.to_string())? {
            Ok(Some((
                r.get(0).map_err(|e| e.to_string())?,
                r.get(1).map_err(|e| e.to_string())?,
                r.get(2).map_err(|e| e.to_string())?,
            )))
        } else {
            Ok(None)
        }
    }

    pub fn save_causality_pair(
        &self,
        case_id: &str,
        drug_name: &str,
        adr_term: &str,
        who: &str,
        kor_score: i32,
        naranjo_score: i32,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO causality_pairs (case_id, drug_name, adr_term, who_grade, kor_score, naranjo_score)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![case_id, drug_name, adr_term, who, kor_score, naranjo_score],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn initializes_adr_note_dir_and_roundtrips_case_and_meddra() {
        let dir = tempdir().unwrap();
        let mut store = AdrStorage::open(dir.path()).unwrap();
        assert!(store.paths.dot_dir.exists());

        store.save_case_json("c1", "박OO IRR", "2026-05-22", "{\"id\":\"c1\"}").unwrap();
        let list = store.list_cases_json().unwrap();
        assert_eq!(list.len(), 1);

        let entries = vec![MeddraLltEntry {
            code: "10051792".into(),
            term: "주입관련반응".into(),
            pt_code: "10051792".into(),
            currency: "Y".into(),
            lang: "ko".into(),
        }];
        let inserted = store.import_meddra_entries(&entries).unwrap();
        assert_eq!(inserted, 1);
        let hits = store.search_meddra("주입", 10).unwrap();
        assert_eq!(hits[0].code, "10051792");

        // Re-importing same entries should not duplicate rows or break search
        store.import_meddra_entries(&entries).unwrap();
        let hits2 = store.search_meddra("100%", 10).unwrap();
        assert!(hits2.is_empty());

        // Duplicate (code, lang) rows in the same import batch upsert cleanly without rolling back.
        let duplicate_batch = vec![
            MeddraLltEntry {
                code: "10051792".into(),
                term: "주입관련반응".into(),
                pt_code: "10051792".into(),
                currency: "Y".into(),
                lang: "ko".into(),
            },
            MeddraLltEntry {
                code: "10051792".into(),
                term: "주입관련반응(갱신)".into(),
                pt_code: "10051792".into(),
                currency: "Y".into(),
                lang: "ko".into(),
            },
        ];
        assert_eq!(store.import_meddra_entries(&duplicate_batch).unwrap(), 1);
        let dedup_hits = store.search_meddra("주입", 10).unwrap();
        assert_eq!(dedup_hits.len(), 1);
        assert_eq!(dedup_hits[0].term, "주입관련반응(갱신)");

        // Replacement import removing a previously Y term (now N) deletes it cleanly
        let replacement = vec![MeddraLltEntry {
            code: "10028228".into(),
            term: "다발성골수종".into(),
            pt_code: "10028228".into(),
            currency: "Y".into(),
            lang: "ko".into(),
        }];
        store.replace_meddra_for_lang("ko", &replacement).unwrap();
        assert!(store.search_meddra("주입", 10).unwrap().is_empty());
        assert_eq!(store.search_meddra("다발성", 10).unwrap().len(), 1);

        store.save_settings_json("{\"onboardingDone\":true}").unwrap();
        assert_eq!(store.read_settings_json().unwrap(), "{\"onboardingDone\":true}");

        store.delete_case("c1").unwrap();
        assert!(store.list_cases_json().unwrap().is_empty());
    }

    #[test]
    fn reports_meddra_counts_by_language_and_total() {
        let dir = tempdir().unwrap();
        let mut store = AdrStorage::open(dir.path()).unwrap();

        assert_eq!(
            store.get_meddra_status().unwrap(),
            MeddraStatus {
                ko_count: 0,
                en_count: 0,
                total_count: 0,
            }
        );

        let ko_entries = vec![
            MeddraLltEntry {
                code: "10051792".into(),
                term: "주입관련반응".into(),
                pt_code: "".into(),
                currency: "Y".into(),
                lang: "ko".into(),
            },
            MeddraLltEntry {
                code: "10028813".into(),
                term: "구역".into(),
                pt_code: "".into(),
                currency: "Y".into(),
                lang: "ko".into(),
            },
        ];
        store.replace_meddra_for_lang("ko", &ko_entries).unwrap();
        assert_eq!(
            store.get_meddra_status().unwrap(),
            MeddraStatus {
                ko_count: 2,
                en_count: 0,
                total_count: 2,
            }
        );

        let en_entries = vec![MeddraLltEntry {
            code: "10028813".into(),
            term: "Nausea".into(),
            pt_code: "".into(),
            currency: "Y".into(),
            lang: "en".into(),
        }];
        store.replace_meddra_for_lang("en", &en_entries).unwrap();
        assert_eq!(
            store.get_meddra_status().unwrap(),
            MeddraStatus {
                ko_count: 2,
                en_count: 1,
                total_count: 3,
            }
        );

        let ko_replacement = vec![MeddraLltEntry {
            code: "10021097".into(),
            term: "저혈압".into(),
            pt_code: "".into(),
            currency: "Y".into(),
            lang: "ko".into(),
        }];
        store.replace_meddra_for_lang("ko", &ko_replacement).unwrap();
        assert_eq!(
            store.get_meddra_status().unwrap(),
            MeddraStatus {
                ko_count: 1,
                en_count: 1,
                total_count: 2,
            }
        );
    }

    #[test]
    fn search_meddra_prefers_exact_then_prefix_then_partial() {
        let dir = tempdir().unwrap();
        let mut store = AdrStorage::open(dir.path()).unwrap();
        let entry = |code: &str, term: &str, lang: &str| MeddraLltEntry {
            code: code.into(),
            term: term.into(),
            pt_code: code.into(),
            currency: "Y".into(),
            lang: lang.into(),
        };
        store
            .replace_meddra_for_lang(
                "ko",
                &[
                    entry("10000001", "전신두드러기", "ko"),
                    entry("10000002", "두드러기성 발진", "ko"),
                    entry("10000003", "두드러기", "ko"),
                    entry("10000004", "만성 두드러기", "ko"),
                ],
            )
            .unwrap();

        let hits = store.search_meddra("두드러기", 10).unwrap();
        assert_eq!(hits[0].term, "두드러기");
        assert_eq!(hits[0].code, "10000003");
        assert_eq!(hits[1].term, "두드러기성 발진");

        // 접두 일치가 부분 일치보다 앞선다.
        let prefix_hits = store.search_meddra("두드러기성", 10).unwrap();
        assert_eq!(prefix_hits[0].term, "두드러기성 발진");
    }

    #[test]
    fn search_meddra_falls_back_to_order_insensitive_multi_word_matching() {
        let dir = tempdir().unwrap();
        let mut store = AdrStorage::open(dir.path()).unwrap();
        let entry = |code: &str, term: &str, lang: &str| MeddraLltEntry {
            code: code.into(),
            term: term.into(),
            pt_code: code.into(),
            currency: "Y".into(),
            lang: lang.into(),
        };
        store
            .replace_meddra_for_lang(
                "en",
                &[
                    entry("10003212", "Arteriosclerosis coronary artery", "en"),
                    entry("10030124", "Oedema peripheral", "en"),
                ],
            )
            .unwrap();

        let hits = store.search_meddra("coronary arteriosclerosis", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].code, "10003212");

        let leg_hits = store.search_meddra("peripheral oedema", 10).unwrap();
        assert_eq!(leg_hits.len(), 1);
        assert_eq!(leg_hits[0].code, "10030124");
    }

    #[test]
    fn meddra_search_handles_korean_spacing_variants() {
        let dir = tempdir().unwrap();
        let mut store = AdrStorage::open(dir.path()).unwrap();
        let entry = |code: &str, term: &str, lang: &str| MeddraLltEntry {
            code: code.into(),
            term: term.into(),
            pt_code: code.into(),
            currency: "Y".into(),
            lang: lang.into(),
        };
        let count = store
            .replace_meddra_for_lang(
                "ko",
                &[
                    entry("10013950", "연하 곤란", "ko"),
                    entry("10047661", "성대 마비", "ko"),
                    entry("10010952", "만성폐쇄성폐질환", "ko"),
                ],
            )
            .unwrap();
        assert_eq!(count, 3);

        let dysphagia_hits = store.search_meddra("연하곤란", 10).unwrap();
        assert_eq!(dysphagia_hits.len(), 1);
        assert_eq!(dysphagia_hits[0].code, "10013950");

        let vf_hits = store.search_meddra("성대마비", 10).unwrap();
        assert_eq!(vf_hits.len(), 1);
        assert_eq!(vf_hits[0].code, "10047661");

        let copd_hits = store.search_meddra("만성 폐쇄성 폐질환", 10).unwrap();
        assert_eq!(copd_hits.len(), 1);
        assert_eq!(copd_hits[0].code, "10010952");
    }

    #[test]
    fn file_only_readers_initialize_defaults_and_read_saved_content_without_db() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join(".adr-note").join("adr-note.sqlite");

        assert!(AdrStorage::read_style_rules_md_at(dir.path())
            .unwrap()
            .contains("ADR Note"));
        assert_eq!(AdrStorage::read_path_b_json_at(dir.path()).unwrap(), "[]");
        assert!(AdrStorage::read_dictionary_json_at(dir.path())
            .unwrap()
            .contains("추적보고"));
        assert_eq!(AdrStorage::read_wiki_refs_json_at(dir.path()).unwrap(), "");
        assert_eq!(AdrStorage::read_settings_json_at(dir.path()).unwrap(), "");
        assert!(!db_path.exists());

        let store = AdrStorage::open(dir.path()).unwrap();
        store.save_settings_json("{\"theme\":\"clean\"}").unwrap();
        assert_eq!(
            AdrStorage::read_settings_json_at(dir.path()).unwrap(),
            "{\"theme\":\"clean\"}"
        );
    }

    #[test]
    fn reopening_storage_after_deleting_db_recreates_schema() {
        let dir = tempdir().unwrap();
        let store = AdrStorage::open(dir.path()).unwrap();
        store.save_case_json("c1", "제목", "2026-12-14", "{\"id\":\"c1\"}").unwrap();
        let db_path = store.paths.db_path.clone();
        drop(store);

        let reopened = AdrStorage::open(dir.path()).unwrap();
        assert_eq!(reopened.list_cases_json().unwrap().len(), 1);
        drop(reopened);

        fs::remove_file(&db_path).unwrap();
        let recreated = AdrStorage::open(dir.path()).unwrap();
        assert!(recreated.list_cases_json().unwrap().is_empty());
    }

    #[test]
    fn concurrent_open_lists_cases_and_meddra_status_without_lock_errors() {
        use std::sync::{Arc, Barrier};
        for iter in 0..100 {
            let dir = tempdir().unwrap();
            let root_a = dir.path().to_path_buf();
            let root_b = dir.path().to_path_buf();
            let barrier = Arc::new(Barrier::new(2));
            let ba = Arc::clone(&barrier);
            let bb = Arc::clone(&barrier);

            let ta = std::thread::spawn(move || {
                ba.wait();
                let store = AdrStorage::open(&root_a)?;
                store.list_cases_json()
            });
            let tb = std::thread::spawn(move || {
                bb.wait();
                let store = AdrStorage::open(&root_b)?;
                store.get_meddra_status()
            });

            let res_a = ta.join().unwrap();
            let res_b = tb.join().unwrap();
            assert!(
                res_a.is_ok() && res_b.is_ok(),
                "iter {iter}: cases={res_a:?}, meddra={res_b:?}"
            );
        }
    }

    #[test]
    fn concurrent_default_file_reads_never_see_empty_or_overwrite_existing() {
        use std::sync::{Arc, Barrier};
        for iter in 0..30 {
            let dir = tempdir().unwrap();
            let barrier = Arc::new(Barrier::new(4));
            let r1 = dir.path().to_path_buf();
            let r2 = dir.path().to_path_buf();
            let r3 = dir.path().to_path_buf();
            let r4 = dir.path().to_path_buf();
            let b1 = Arc::clone(&barrier);
            let b2 = Arc::clone(&barrier);
            let b3 = Arc::clone(&barrier);
            let b4 = Arc::clone(&barrier);

            let t1 = std::thread::spawn(move || {
                b1.wait();
                AdrStorage::read_style_rules_md_at(&r1)
            });
            let t2 = std::thread::spawn(move || {
                b2.wait();
                AdrStorage::read_dictionary_json_at(&r2)
            });
            let t3 = std::thread::spawn(move || {
                b3.wait();
                AdrStorage::read_path_b_json_at(&r3)
            });
            let t4 = std::thread::spawn(move || {
                b4.wait();
                AdrStorage::read_settings_json_at(&r4)
            });

            let rules = t1.join().unwrap().unwrap();
            let dict = t2.join().unwrap().unwrap();
            let path_b = t3.join().unwrap().unwrap();
            let settings = t4.join().unwrap().unwrap();
            assert!(rules.contains("ADR Note"), "iter {iter}: rules={rules:?}");
            assert!(dict.contains("추적보고"), "iter {iter}: dict={dict:?}");
            assert_eq!(path_b, "[]", "iter {iter}");
            assert_eq!(settings, "", "iter {iter}");
        }

        let custom_dir = tempdir().unwrap();
        let dot_dir = custom_dir.path().join(".adr-note");
        fs::create_dir_all(&dot_dir).unwrap();
        fs::write(dot_dir.join("dictionary.json"), "[\"사용자사전\"]").unwrap();
        assert_eq!(
            AdrStorage::read_dictionary_json_at(custom_dir.path()).unwrap(),
            "[\"사용자사전\"]"
        );
    }

    #[test]
    fn same_path_db_deletion_empty_file_and_legacy_schema_recover_without_data_loss() {
        let dir = tempdir().unwrap();
        let store = AdrStorage::open(dir.path()).unwrap();
        store.save_case_json("c1", "제목", "2026-12-14", "{\"id\":\"c1\"}").unwrap();
        let db_path = store.paths.db_path.clone();
        drop(store);

        let reopened = AdrStorage::open(dir.path()).unwrap();
        assert_eq!(reopened.list_cases_json().unwrap().len(), 1);
        drop(reopened);

        fs::remove_file(&db_path).unwrap();
        let deleted_reopened = AdrStorage::open(dir.path()).unwrap();
        assert!(deleted_reopened.list_cases_json().unwrap().is_empty());
        drop(deleted_reopened);

        fs::write(&db_path, b"").unwrap();
        let empty_reopened = AdrStorage::open(dir.path()).unwrap();
        assert!(empty_reopened.list_cases_json().unwrap().is_empty());
        drop(empty_reopened);

        fs::remove_file(&db_path).unwrap();
        {
            let legacy_conn = Connection::open(&db_path).unwrap();
            legacy_conn
                .execute_batch(
                    "
                    CREATE TABLE cases (
                        id TEXT PRIMARY KEY,
                        title TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        payload_json TEXT NOT NULL
                    );
                    CREATE TABLE meddra_fts (term TEXT);
                    INSERT INTO cases (id, title, updated_at, payload_json)
                    VALUES ('legacy_1', '기존 문서', '2026-12-01', '{\"id\":\"legacy_1\"}');
                    ",
                )
                .unwrap();
        }
        let legacy_reopened = AdrStorage::open(dir.path()).unwrap();
        assert_eq!(
            legacy_reopened.list_cases_json().unwrap(),
            vec!["{\"id\":\"legacy_1\"}".to_string()]
        );
        assert_eq!(legacy_reopened.get_meddra_status().unwrap().total_count, 0);
        assert!(schema_is_ready(&legacy_reopened.conn).unwrap());
    }

    #[test]
    fn failed_db_initialization_retries_cleanly_after_blocker_is_removed() {
        let dir = tempdir().unwrap();
        let dot_dir = dir.path().join(".adr-note");
        let db_path = dot_dir.join("adr-note.sqlite");
        fs::create_dir_all(&db_path).unwrap();

        assert!(AdrStorage::open(dir.path()).is_err());

        fs::remove_dir_all(&db_path).unwrap();
        let recovered = AdrStorage::open(dir.path()).unwrap();
        assert!(recovered.list_cases_json().unwrap().is_empty());
    }
}
