use crate::clinical::meddra::MeddraLltEntry;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

#[derive(Default)]
struct MeddraImportSlot {
    next_seq: u64,
    last_committed_seq: u64,
    commit_lock: Arc<Mutex<()>>,
}

static MEDDRA_IMPORT_SLOTS: LazyLock<Mutex<HashMap<(PathBuf, String), MeddraImportSlot>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Assigns a monotonic ticket per workspace and language before async parsing starts.
pub fn next_meddra_import_ticket(root: &Path, lang: &str) -> (u64, Arc<Mutex<()>>) {
    let key = (root.to_path_buf(), lang.trim().to_ascii_lowercase());
    let mut slots = MEDDRA_IMPORT_SLOTS.lock().unwrap_or_else(|e| e.into_inner());
    let slot = slots.entry(key).or_default();
    slot.next_seq += 1;
    (slot.next_seq, Arc::clone(&slot.commit_lock))
}

/// Runs `commit` only if no newer ticket for the same workspace and language already committed.
pub fn commit_meddra_import_ordered<F>(
    root: &Path,
    lang: &str,
    seq: u64,
    commit_lock: &Mutex<()>,
    commit: F,
) -> Result<usize, String>
where
    F: FnOnce() -> Result<usize, String>,
{
    let _commit_guard = commit_lock.lock().unwrap_or_else(|e| e.into_inner());
    let key = (root.to_path_buf(), lang.trim().to_ascii_lowercase());
    {
        let slots = MEDDRA_IMPORT_SLOTS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = slots.get(&key) {
            if seq < slot.last_committed_seq {
                return Err("더 최신 MedDRA 임포트가 이미 반영되어 이전 작업을 건너뛰었습니다.".into());
            }
        }
    }
    let count = commit()?;
    let mut slots = MEDDRA_IMPORT_SLOTS.lock().unwrap_or_else(|e| e.into_inner());
    let slot = slots.entry(key).or_default();
    if seq > slot.last_committed_seq {
        slot.last_committed_seq = seq;
    }
    Ok(count)
}

mod workspace_fs;
pub mod emr_store;
mod emr_search;

pub use workspace_fs::WorkspacePaths;
use workspace_fs::{ensure_workspace_files, initialized_db_paths, schema_is_ready, workspace_lock, WORKSPACE_DB_LOCKS};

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
            emr_store::ensure_schema(&conn)?;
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
        let has_legacy_causality_pairs: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'causality_pairs')",
                [],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if has_legacy_causality_pairs {
            tx.execute("DELETE FROM causality_pairs WHERE case_id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        tx.execute("DELETE FROM cases WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        emr_store::delete_emr_for_case(&self.conn, id)
    }

    pub fn index_emr_document(
        &self,
        raw_text: &str,
        case_id: &str,
        source_id: Option<&str>,
        primary_dept: Option<&str>,
        reference_date: Option<&str>,
    ) -> Result<crate::clinical::emr_index::EmrIndexDocument, String> {
        let doc = crate::clinical::emr_index::index_emr(
            raw_text,
            case_id,
            source_id,
            primary_dept,
            reference_date,
        );
        emr_store::ensure_schema(&self.conn)?;
        emr_store::persist_emr_index(&self.conn, &doc)?;
        Ok(doc)
    }

    pub fn load_emr_index(
        &self,
        case_id: &str,
    ) -> Result<Option<crate::clinical::emr_index::EmrIndexDocument>, String> {
        emr_store::load_emr_index(&self.conn, case_id)
    }

    pub fn search_emr_spans(
        &self,
        case_id: &str,
        query: &str,
        pool: Option<&str>,
        limit: usize,
    ) -> Result<Vec<crate::clinical::emr_index::EmrSpanSearchHit>, String> {
        emr_store::search_emr_spans(&self.conn, case_id, query, pool, limit)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_emr_span_pool(
        &self,
        case_id: &str,
        source_id: &str,
        span_id: &str,
        pool: &str,
        reason_code: &str,
        reason_label: &str,
        promoted_by: &str,
    ) -> Result<(), String> {
        emr_store::update_span_pool(
            &self.conn,
            case_id,
            source_id,
            span_id,
            pool,
            reason_code,
            reason_label,
            promoted_by,
        )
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
        if q.len() == 8 && q.bytes().all(|b| b.is_ascii_digit()) {
            let mut code_stmt = self
                .conn
                .prepare(
                    "SELECT code, term, pt_code, lang FROM meddra_llt
                     WHERE code = ?1
                     ORDER BY lang ASC
                     LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let code_rows = code_stmt
                .query_map(params![q, limit as i64], map_row)
                .map_err(|e| e.to_string())?;
            let mut exact_hits = Vec::new();
            for row in code_rows {
                exact_hits.push(row.map_err(|e| e.to_string())?);
            }
            if !exact_hits.is_empty() {
                return Ok(exact_hits);
            }
        }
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
}

#[cfg(test)]
mod tests;
