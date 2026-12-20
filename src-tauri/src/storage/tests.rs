use super::*;
use crate::clinical::meddra::MeddraLltEntry;
use rusqlite::Connection;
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

#[test]
fn search_meddra_uses_exact_code_fast_path_and_falls_back_on_partial_or_missing() {
    let dir = tempdir().unwrap();
    let mut store = AdrStorage::open(dir.path()).unwrap();
    let entries = vec![
        MeddraLltEntry {
            code: "10037087".into(),
            term: "발진".into(),
            pt_code: "10037844".into(),
            currency: "Y".into(),
            lang: "ko".into(),
        },
        MeddraLltEntry {
            code: "10037087".into(),
            term: "Pruritus".into(),
            pt_code: "10037087".into(),
            currency: "Y".into(),
            lang: "en".into(),
        },
        MeddraLltEntry {
            code: "10012345".into(),
            term: "Code 10099999 ref".into(),
            pt_code: "10012345".into(),
            currency: "Y".into(),
            lang: "en".into(),
        },
    ];
    store.import_meddra_entries(&entries).unwrap();

    let exact = store.search_meddra("10037087", 20).unwrap();
    assert_eq!(exact.len(), 2);
    assert_eq!(exact[0].lang, "en");
    assert_eq!(exact[1].lang, "ko");

    let fallback = store.search_meddra("10099999", 20).unwrap();
    assert_eq!(fallback.len(), 1);
    assert_eq!(fallback[0].code, "10012345");

    let partial = store.search_meddra("10037", 20).unwrap();
    assert_eq!(partial.len(), 2);
}

#[test]
fn legacy_db_with_causality_pairs_still_opens_and_fast_cached_reopen_keeps_emr_tables() {
    let dir = tempdir().unwrap();
    let store = AdrStorage::open(dir.path()).unwrap();
    store
        .conn
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS causality_pairs (
                case_id TEXT NOT NULL,
                drug_name TEXT NOT NULL,
                adr_term TEXT NOT NULL,
                who_grade TEXT NOT NULL,
                kor_score INTEGER NOT NULL,
                naranjo_score INTEGER NOT NULL,
                PRIMARY KEY (case_id, drug_name, adr_term)
            );",
        )
        .unwrap();
    store
        .conn
        .execute(
            "INSERT INTO causality_pairs (case_id, drug_name, adr_term, who_grade, kor_score, naranjo_score)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params!["legacy_cp", "가상약 A", "발진", "Possible", 3, 4],
        )
        .unwrap();
    store.save_case_json("legacy_cp", "구형 케이스", "2026-12-01", "{\"id\":\"legacy_cp\"}").unwrap();
    drop(store);

    let reopened = AdrStorage::open(dir.path()).unwrap();
    assert!(schema_is_ready(&reopened.conn).unwrap());
    assert!(reopened.load_emr_index("legacy_cp").unwrap().is_none());
    reopened.delete_case("legacy_cp").unwrap();
    let remaining_pairs: i64 = reopened
        .conn
        .query_row("SELECT COUNT(*) FROM causality_pairs WHERE case_id = 'legacy_cp'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(remaining_pairs, 0);
    assert!(reopened.list_cases_json().unwrap().is_empty());
}

#[test]
fn fast_cached_reopen_migrates_when_emr_spans_starts_doc_column_is_missing() {
    let dir = tempdir().unwrap();
    let store = AdrStorage::open(dir.path()).unwrap();
    store
        .conn
        .execute_batch(
            "DROP TABLE emr_spans;
             CREATE TABLE emr_spans (
                 span_id       TEXT NOT NULL,
                 source_id     TEXT NOT NULL,
                 case_id       TEXT NOT NULL,
                 seq           INTEGER NOT NULL,
                 parent_id     TEXT,
                 node_level    INTEGER NOT NULL,
                 doc_type      TEXT NOT NULL,
                 event_date    TEXT,
                 event_time    TEXT,
                 dept          TEXT,
                 section_kind  TEXT NOT NULL,
                 char_start    INTEGER NOT NULL,
                 char_end      INTEGER NOT NULL,
                 line_start    INTEGER NOT NULL,
                 line_end      INTEGER NOT NULL,
                 raw_excerpt   TEXT NOT NULL,
                 PRIMARY KEY (source_id, span_id)
             );",
        )
        .unwrap();
    assert!(!schema_is_ready(&store.conn).unwrap());
    drop(store);

    let reopened = AdrStorage::open(dir.path()).unwrap();
    assert!(schema_is_ready(&reopened.conn).unwrap());
}

#[test]
fn meddra_import_ordering_rejects_stale_commit_and_isolates_languages() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let (seq1, lock_ko1) = next_meddra_import_ticket(root, "ko");
    let (seq2, lock_ko2) = next_meddra_import_ticket(root, "ko");
    let (seq_en, lock_en) = next_meddra_import_ticket(root, "en");

    assert_eq!(commit_meddra_import_ordered(root, "ko", seq2, &lock_ko2, || Ok(2)).unwrap(), 2);
    let mut ran_stale = false;
    let stale = commit_meddra_import_ordered(root, "ko", seq1, &lock_ko1, || {
        ran_stale = true;
        Ok(1)
    });
    assert!(stale.is_err());
    assert!(!ran_stale);
    assert_eq!(commit_meddra_import_ordered(root, "en", seq_en, &lock_en, || Ok(3)).unwrap(), 3);

    let (seq3, lock_ko3) = next_meddra_import_ticket(root, "ko");
    assert_eq!(commit_meddra_import_ordered(root, "ko", seq3, &lock_ko3, || Ok(4)).unwrap(), 4);
}
