use super::*;
use axum::{
    routing::{get, post},
    Json, Router,
};
use std::sync::{Arc, Mutex};

// Exercise the same WebDriver requests a glasses refresh makes, without an X account.
#[tokio::test]
async fn refresh_waits_for_following_then_returns_posts_and_closes_the_browser() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let navigation = calls.clone();
    let polling = calls.clone();
    let closing = calls.clone();
    let router = Router::new()
        .route("/status", get(|| async {
            Json(json!({"value":{"nodes":[{"slots":[{"session":{"sessionId":"reader"}}]}]}}))
        }))
        .route("/session/reader/url", post(move |Json(data): Json<Value>| async move {
            assert_eq!(data["url"], HOME);
            navigation.lock().unwrap().push("navigate");
            Json(json!({"value":null}))
        }))
        .route("/session/reader/execute/sync", post(move |Json(data): Json<Value>| {
            let polling = polling.clone();
            async move {
                assert_eq!(data["script"], include_str!("../following.js"));
                let mut calls = polling.lock().unwrap();
                let ready = calls.contains(&"poll");
                calls.push("poll");
                let page = if ready {
                    json!({"state":"ready","posts":[{"id":"42","author":"@reader","text":"A post"}]})
                } else {
                    json!({"state":"wait"})
                };
                Json(json!({"value":page}))
            }
        }))
        .route("/session/reader", axum::routing::delete(move || async move {
            closing.lock().unwrap().push("close");
            Json(json!({"value":null}))
        }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let browser = Browser {
        grid: format!("http://{}", listener.local_addr().unwrap()),
        client: Client::new(),
    };
    let server = tokio::spawn(async { axum::serve(listener, router).await.unwrap() });
    let posts = browser.following().await.ok().expect("refresh succeeded");
    assert_eq!(posts[0]["id"], "42");
    assert_eq!(
        *calls.lock().unwrap(),
        ["navigate", "poll", "poll", "close"]
    );
    server.abort();
}
