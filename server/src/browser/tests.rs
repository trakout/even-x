use super::*;
use axum::{
    extract::Query,
    routing::{get, post},
    Json, Router,
};
use std::sync::{Arc, Mutex};

#[tokio::test]
async fn sign_in_activates_the_tracked_tab_for_vnc() {
    let activated = Arc::new(Mutex::new(false));
    let recorded = activated.clone();
    let router = existing_tab().layer(axum::middleware::from_fn(
        move |request: axum::extract::Request, next: axum::middleware::Next| {
            let recorded = recorded.clone();
            async move {
                if request.uri().path().ends_with("/activate") {
                    *recorded.lock().unwrap() = true;
                }
                next.run(request).await
            }
        },
    ));
    let (browser, server) = serve(router).await;
    assert!(browser.open_home().await.is_ok());
    assert!(
        *activated.lock().unwrap(),
        "API tab must be the window visible through VNC"
    );
    server.abort();
}

#[tokio::test]
async fn following_deadline_covers_stalled_tab_lookup() {
    let router = Router::new().route(
        "/tabs",
        get(|| async { std::future::pending::<Json<Value>>().await }),
    );
    let (browser, server) = serve(router).await;
    let mut browser = browser;
    browser.operation_timeout = Duration::from_millis(100);
    let result = tokio::time::timeout(Duration::from_secs(2), browser.following()).await;
    server.abort();
    let error = result
        .expect("refresh must have its own total deadline")
        .expect_err("timeout error");
    assert_eq!(error.0, StatusCode::GATEWAY_TIMEOUT);
    assert!(error.1.contains("timed out"));
}

#[tokio::test]
async fn setup_deadline_covers_stalled_viewport() {
    let router = tab_routes().route(
        "/tabs/reader/viewport",
        post(|| async { std::future::pending::<Json<Value>>().await }),
    );
    let (mut browser, server) = serve(router).await;
    browser.operation_timeout = Duration::from_millis(100);
    let result = tokio::time::timeout(Duration::from_secs(2), browser.open_home()).await;
    server.abort();
    let error = result
        .expect("setup must have its own total deadline")
        .expect_err("timeout error");
    assert_eq!(error.0, StatusCode::GATEWAY_TIMEOUT);
}

#[tokio::test]
async fn following_deadline_is_shared_across_setup_and_evaluation() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let recorded = calls.clone();
    let router = existing_tab()
        .route(
            "/tabs/reader/evaluate",
            post(|| async { Json(json!({"result":{"state":"ready","posts":[]}})) }),
        )
        .layer(axum::middleware::from_fn(
            move |request: axum::extract::Request, next: axum::middleware::Next| {
                let recorded = recorded.clone();
                async move {
                    recorded
                        .lock()
                        .unwrap()
                        .push(request.uri().path().to_owned());
                    // Each individual request is below the budget; their sum is not.
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    next.run(request).await
                }
            },
        ));
    let (mut browser, server) = serve(router).await;
    browser.operation_timeout = Duration::from_millis(500);
    let result = tokio::time::timeout(Duration::from_secs(2), browser.following()).await;
    server.abort();
    let error = result
        .expect("bounded refresh")
        .expect_err("cumulative time must exhaust the budget");
    assert_eq!(error.0, StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(
        *calls.lock().unwrap(),
        [
            "/tabs",
            "/tabs/reader/navigate",
            "/tabs/reader/viewport",
            "/tabs/reader/evaluate"
        ]
    );
}

#[tokio::test]
async fn stalled_evaluation_returns_json_timeout_and_releases_refresh_lock() {
    use axum::{
        extract::State,
        http::{header, HeaderMap},
        response::IntoResponse,
    };
    use std::sync::atomic::{AtomicBool, Ordering};
    let stalled = Arc::new(AtomicBool::new(true));
    let evaluating = stalled.clone();
    let router = existing_tab().route(
        "/tabs/reader/evaluate",
        post(move || {
            let evaluating = evaluating.clone();
            async move {
                if evaluating.swap(false, Ordering::SeqCst) {
                    std::future::pending::<()>().await;
                }
                Json(json!({"result":{"state":"ready","posts":[{"id":"recovered"}]}}))
            }
        }),
    );
    let (mut browser, server) = serve(router).await;
    browser.operation_timeout = Duration::from_millis(100);
    let app = Arc::new(crate::App {
        key: "test-key".into(),
        reader: "reader-token".into(),
        desktop: tokio::sync::Mutex::new(None),
        browser: tokio::sync::Mutex::new(browser),
    });
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        "Bearer reader-token".parse().unwrap(),
    );
    let first = tokio::time::timeout(
        Duration::from_secs(2),
        crate::following(State(app.clone()), headers.clone()),
    )
    .await;
    let response = match first.expect("handler must return before phone timeout") {
        Ok(_) => panic!("stalled evaluation must time out"),
        Err(error) => error.into_response(),
    };
    assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
    let body = axum::body::to_bytes(response.into_body(), 2048)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        body["error"],
        "The private browser timed out. Retry in a moment."
    );
    assert!(!stalled.load(Ordering::SeqCst));
    assert!(
        app.browser.try_lock().is_ok(),
        "timeout must release the handler lock"
    );
    let second = crate::following(State(app), headers)
        .await
        .ok()
        .expect("retry must not be busy or poisoned");
    assert_eq!(second.0["posts"][0]["id"], "recovered");
    server.abort();
}

#[tokio::test]
async fn following_preserves_sign_in_and_not_ready_errors() {
    for (state, expected) in [
        ("login", SIGN_IN),
        ("unknown", NOT_READY),
        ("wait", NOT_READY),
    ] {
        let router = existing_tab().route(
            "/tabs/reader/evaluate",
            post(move || async move { Json(json!({"ok":true,"result":{"state":state}})) }),
        );
        let (browser, server) = serve(router).await;
        let started = Instant::now();
        let error = browser.following().await.expect_err("must report error");
        assert_eq!((error.0, error.1), (expected.0, expected.1));
        if state == "wait" {
            assert!(started.elapsed() >= Duration::from_secs(18));
        }
        server.abort();
    }
}

#[tokio::test]
async fn browser_failures_are_unavailable_not_sign_in() {
    for router in [
        Router::new().route("/tabs", get(|| async { StatusCode::FORBIDDEN })),
        Router::new().route("/tabs", get(|| async { "not json" })),
        Router::new().route("/tabs", get(|| async { Json(json!({"value":{}})) })),
        existing_tab().route(
            "/tabs/reader/evaluate",
            post(|| async { Json(json!({"ok":true})) }),
        ),
    ] {
        let (browser, server) = serve(router).await;
        let error = browser
            .following()
            .await
            .expect_err("must report unavailable");
        assert_eq!((error.0, error.1), (UNAVAILABLE.0, UNAVAILABLE.1));
        server.abort();
    }
}

#[tokio::test]
async fn open_home_sizes_the_phone_viewport() {
    let sized = Arc::new(Mutex::new(false));
    let recorded = sized.clone();
    let router = tab_routes().route(
        "/tabs/reader/viewport",
        post(move |Json(data): Json<Value>| async move {
            assert_eq!(data, json!({"userId":"even-x","width":412,"height":640}));
            *recorded.lock().unwrap() = true;
            Json(json!({"ok":true,"width":412,"height":640}))
        }),
    );
    let (browser, server) = serve(router).await;
    assert!(browser.open_home().await.is_ok());
    assert!(*sized.lock().unwrap());
    server.abort();
}

#[tokio::test]
async fn configured_camofox_url_and_key_authenticate_every_request() {
    let router = existing_tab()
        .route(
            "/tabs/reader/evaluate",
            post(|| async { Json(json!({"ok":true,"result":{"state":"ready","posts":[]}})) }),
        )
        .layer(axum::middleware::from_fn(
            |request: axum::extract::Request, next: axum::middleware::Next| async move {
                assert_eq!(
                    request.headers().get("authorization").unwrap(),
                    "Bearer test-key"
                );
                next.run(request).await
            },
        ));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let old_url = std::env::var_os("CAMOFOX_URL");
    let old_key = std::env::var_os("CAMOFOX_API_KEY");
    std::env::set_var("CAMOFOX_URL", &url);
    std::env::set_var("CAMOFOX_API_KEY", "test-key");
    let browser = Browser::new();
    for (name, value) in [("CAMOFOX_URL", old_url), ("CAMOFOX_API_KEY", old_key)] {
        if let Some(value) = value {
            std::env::set_var(name, value);
        } else {
            std::env::remove_var(name);
        }
    }
    assert_eq!(browser.base_url, url);
    let server = tokio::spawn(async { axum::serve(listener, router).await.unwrap() });
    assert_eq!(browser.following().await.ok(), Some(json!([])));
    server.abort();
}

#[tokio::test]
async fn following_polls_iife_and_keeps_session_alive() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let polling = calls.clone();
    let unexpected = calls.clone();
    let router = existing_tab().route("/tabs/reader/evaluate", post(move |Json(data): Json<Value>| {
        let polling = polling.clone();
        async move {
            assert_eq!(data["userId"], "even-x");
            assert_eq!(data["expression"], format!("(() => {{\n{}\n}})()", include_str!("../following.js")));
            let mut calls = polling.lock().unwrap();
            let ready = !calls.is_empty();
            calls.push("evaluate");
            Json(json!({"ok":true,"result":if ready { json!({"state":"ready","posts":[{"id":"42"}]}) } else { json!({"state":"wait"}) }}))
        }
    })).fallback(move || async move {
        unexpected.lock().unwrap().push("unexpected request");
        StatusCode::NOT_FOUND
    });
    let (browser, server) = serve(router).await;
    let posts = browser.following().await.ok().expect("refresh succeeded");
    assert_eq!(posts[0]["id"], "42");
    assert_eq!(*calls.lock().unwrap(), ["evaluate", "evaluate"]);
    server.abort();
}

fn existing_tab() -> Router {
    tab_routes().route("/tabs/reader/viewport", post(viewport))
}

async fn viewport(Json(data): Json<Value>) -> Json<Value> {
    assert_eq!(data, json!({"userId":"even-x","width":412,"height":640}));
    Json(json!({"ok":true,"width":412,"height":640}))
}

async fn activate(Json(data): Json<Value>) -> Json<Value> {
    assert_eq!(data, json!({"userId":"even-x"}));
    Json(json!({"ok":true}))
}

fn tab_routes() -> Router {
    Router::new()
        .route("/tabs/reader/activate", post(activate))
        .route(
            "/tabs",
            get(|| async {
                Json(json!({"running":true,"tabs":[{"tabId":"reader","listItemId":"following"}]}))
            }),
        )
        .route(
            "/tabs/reader/navigate",
            post(|| async { Json(json!({"ok":true})) }),
        )
}

#[tokio::test]
async fn open_home_creates_one_tab_then_reattaches() {
    let created = Arc::new(Mutex::new(false));
    let listing = created.clone();
    let creating = created.clone();
    let router = Router::new()
        .route(
            "/tabs",
            get(move || {
                let listing = listing.clone();
                async move {
                    let tabs = if *listing.lock().unwrap() {
                        json!([{"tabId":"reader","listItemId":"following"}])
                    } else {
                        json!([])
                    };
                    Json(json!({"running":true,"tabs":tabs}))
                }
            })
            .post(move |Json(data): Json<Value>| {
                let creating = creating.clone();
                async move {
                    assert_eq!(
                        data,
                        json!({"userId":"even-x","sessionKey":"following","url":HOME})
                    );
                    assert!(!*creating.lock().unwrap(), "must not duplicate the tab");
                    *creating.lock().unwrap() = true;
                    Json(json!({"tabId":"reader","url":HOME}))
                }
            }),
        )
        .route(
            "/tabs/reader/navigate",
            post(|| async { Json(json!({"ok":true})) }),
        )
        .route("/tabs/reader/viewport", post(viewport));
    let router = router.route("/tabs/reader/activate", post(activate));
    let (browser, server) = serve(router).await;
    for _ in 0..2 {
        assert_eq!(browser.open_home().await.ok().as_deref(), Some("reader"));
    }
    assert!(*created.lock().unwrap());
    server.abort();
}

async fn serve(router: Router) -> (Browser, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let browser = Browser {
        operation_timeout: OPERATION_TIMEOUT,
        client: Client::new(),
        base_url: format!("http://{}", listener.local_addr().unwrap()),
        api_key: "test-key".into(),
    };
    let server = tokio::spawn(async { axum::serve(listener, router).await.unwrap() });
    (browser, server)
}

#[tokio::test]
async fn open_home_reuses_the_existing_camofox_tab() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let navigation = calls.clone();
    let router = Router::new()
        .route(
            "/tabs",
            get(|Query(query): Query<Value>| async move {
                assert_eq!(query["userId"], "even-x");
                Json(json!({"running":true,"tabs":[{"tabId":"reader","listItemId":"following"}]}))
            }),
        )
        .route(
            "/tabs/reader/navigate",
            post(move |Json(data): Json<Value>| async move {
                assert_eq!(data, json!({"userId":"even-x","url":HOME}));
                navigation.lock().unwrap().push("navigate");
                Json(json!({"ok":true}))
            }),
        )
        .route("/tabs/reader/viewport", post(viewport));
    let router = router.route("/tabs/reader/activate", post(activate));
    let (browser, server) = serve(router).await;
    assert_eq!(browser.open_home().await.ok().as_deref(), Some("reader"));
    assert_eq!(*calls.lock().unwrap(), ["navigate"]);
    server.abort();
}
