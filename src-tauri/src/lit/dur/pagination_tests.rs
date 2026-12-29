use super::{fetch_mfds_dur_items_with, IngredientDur};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

struct DurPage {
    rows: u64,
    page: u64,
    body: serde_json::Value,
}

struct DurPageServer {
    base_url: String,
    requested: Arc<Mutex<Vec<(u64, u64)>>>,
    handle: tokio::task::JoinHandle<()>,
}

async fn spawn_dur_pages(pages: Vec<DurPage>) -> DurPageServer {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let requested = Arc::new(Mutex::new(Vec::new()));
    let requested_bg = Arc::clone(&requested);
    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else { break };
            let mut buf = [0u8; 4096];
            let Ok(n) = stream.read(&mut buf).await else { continue };
            if n == 0 {
                continue;
            }
            let req = String::from_utf8_lossy(&buf[..n]);
            let query = req
                .lines()
                .next()
                .and_then(|line| line.split_whitespace().nth(1))
                .and_then(|path| path.split_once('?').map(|(_, q)| q))
                .unwrap_or("");
            let mut rows = 0u64;
            let mut page = 0u64;
            for pair in query.split('&') {
                if let Some((key, value)) = pair.split_once('=') {
                    match key {
                        "rows" => rows = value.parse().unwrap_or(0),
                        "page" => page = value.parse().unwrap_or(0),
                        _ => {}
                    }
                }
            }
            requested_bg.lock().unwrap().push((rows, page));
            let body = pages
                .iter()
                .find(|entry| entry.rows == rows && entry.page == page)
                .map(|entry| entry.body.to_string())
                .unwrap_or_else(|| serde_json::json!({ "body": { "totalCount": 0, "items": [] } }).to_string());
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    DurPageServer {
        base_url: format!("http://{addr}"),
        requested,
        handle,
    }
}

fn dur_pages_with_match_on_page_2() -> Vec<DurPage> {
    let unrelated = serde_json::json!({
        "body": {
            "totalCount": 550,
            "items": [{
                "ITEM_NAME": "심바로드정20밀리그램",
                "INGR_CODE": "D001",
                "MIXTURE_INGR_KOR_NAME": "다른약",
                "PROHBT_CONTENT": "무관한 안내"
            }]
        }
    });
    let page2 = serde_json::json!({
        "body": {
            "totalCount": 550,
            "items": [{
                "ITEM_NAME": "심바로드정20밀리그램",
                "INGR_CODE": "D001",
                "MIXTURE_INGR_KOR_NAME": "합성상대약",
                "PROHBT_CONTENT": "합성 병용금기 경고"
            }]
        }
    });
    vec![
        DurPage { rows: 100, page: 1, body: unrelated.clone() },
        DurPage { rows: 500, page: 1, body: unrelated },
        DurPage { rows: 500, page: 2, body: page2 },
    ]
}

#[tokio::test]
async fn fast_path_match_returns_without_reading_next_pages() {
    let server = spawn_dur_pages(dur_pages_with_match_on_page_2()).await;
    let base_url = server.base_url;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let ingredient = IngredientDur { client: &client, svc_key: "test-key" };
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_ref = Arc::clone(&calls);
    let hits = fetch_mfds_dur_items_with(
        &ingredient,
        move |rows, page| format!("{base_url}/?rows={rows}&page={page}"),
        "심바로드정",
        Some("합성상대약"),
        "병용금기",
        move |_product, _partner_names| {
            let calls_ref = Arc::clone(&calls_ref);
            async move {
                calls_ref.fetch_add(1, Ordering::SeqCst);
                Some(vec![serde_json::json!({
                    "ITEM_NAME": "심바로드정20밀리그램",
                    "MIXTURE_INGR_KOR_NAME": "합성상대약",
                    "PROHBT_CONTENT": "빠른 경로 경고"
                })])
            }
        },
    )
    .await;
    server.handle.abort();
    assert_eq!(hits.len(), 1);
    assert!(hits[0].quote.contains("빠른 경로 경고"));
    assert_eq!(*server.requested.lock().unwrap(), vec![(100, 1)]);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn empty_unmatched_or_failed_ingredient_lookup_continues_to_next_product_page() {
    let cases = [
        ("empty", Some(vec![])),
        (
            "unmatched",
            Some(vec![serde_json::json!({
                "ITEM_NAME": "심바로드정20밀리그램",
                "MIXTURE_INGR_KOR_NAME": "다른성분",
                "PROHBT_CONTENT": "무관 경고"
            })]),
        ),
        (
            "blank_content",
            Some(vec![serde_json::json!({
                "ITEM_NAME": "심바로드정20밀리그램",
                "MIXTURE_INGR_KOR_NAME": "합성상대약",
                "PROHBT_CONTENT": "   "
            })]),
        ),
        ("failed", None),
    ];
    for (label, lookup_result) in cases {
        let server = spawn_dur_pages(dur_pages_with_match_on_page_2()).await;
        let base_url = server.base_url;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let ingredient = IngredientDur { client: &client, svc_key: "test-key" };
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_ref = Arc::clone(&calls);
        let hits = fetch_mfds_dur_items_with(
            &ingredient,
            move |rows, page| format!("{base_url}/?rows={rows}&page={page}"),
            "심바로드정",
            Some("합성상대약"),
            "병용금기",
            move |_product, _partner_names| {
                let calls_ref = Arc::clone(&calls_ref);
                let result = lookup_result.clone();
                async move {
                    calls_ref.fetch_add(1, Ordering::SeqCst);
                    result
                }
            },
        )
        .await;
        server.handle.abort();
        assert_eq!(hits.len(), 1, "{label}");
        assert!(hits[0].quote.contains("합성 병용금기 경고"), "{label}");
        assert_eq!(*server.requested.lock().unwrap(), vec![(100, 1), (500, 1), (500, 2)], "{label}");
        assert_eq!(calls.load(Ordering::SeqCst), 1, "{label}");
    }
}
