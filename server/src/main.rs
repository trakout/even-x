mod browser;

use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use browser::Browser;
use qrcode::{render::unicode::Dense1x2, QrCode};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env,
    sync::Arc,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::sync::Mutex;

#[derive(Clone, Copy)]
struct Problem(StatusCode, &'static str);

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

type Result<T> = std::result::Result<T, Problem>;
const UNPAIRED: Problem = Problem(
    StatusCode::UNAUTHORIZED,
    "Pair this phone with your server.",
);
const BUSY: Problem = Problem(
    StatusCode::CONFLICT,
    "A refresh is already in progress. Try again shortly.",
);

struct App {
    key: String,
    reader: String,
    desktop: Mutex<Option<(String, Instant)>>,
    browser: Mutex<Browser>,
}

fn matches(a: &str, b: &str) -> bool {
    bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .into_iter()
        .flat_map(|s| s.split(';'))
        .filter_map(|s| s.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map_or("", |(_, v)| v)
}

// The reverse proxy overwrites Host with the original request's authority.
fn same_origin(headers: &HeaderMap) -> Result<()> {
    let host = headers
        .get(header::HOST)
        .and_then(|x| x.to_str().ok())
        .unwrap_or("");
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|x| x.to_str().ok())
        .unwrap_or("");
    if !host.is_empty()
        && (origin == format!("https://{host}") || origin == format!("http://{host}"))
    {
        Ok(())
    } else {
        Err(Problem(
            StatusCode::FORBIDDEN,
            "Open this page on your own server.",
        ))
    }
}

fn reader(app: &App, headers: &HeaderMap) -> Result<()> {
    if matches(cookie(headers, "even_reader"), &app.reader) {
        Ok(())
    } else {
        Err(UNPAIRED)
    }
}

#[derive(Deserialize)]
struct Pair {
    key: String,
}

async fn pair(
    State(app): State<Arc<App>>,
    h: HeaderMap,
    Json(input): Json<Pair>,
) -> Result<Response> {
    same_origin(&h)?;
    if !matches(&input.key, &app.key) {
        return Err(UNPAIRED);
    }
    Ok((
        [(
            header::SET_COOKIE,
            format!(
                "even_reader={}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=31536000",
                app.reader
            ),
        )],
        StatusCode::NO_CONTENT,
    )
        .into_response())
}

async fn status(State(app): State<Arc<App>>, h: HeaderMap) -> Json<Value> {
    Json(json!({ "paired": reader(&app, &h).is_ok() }))
}

async fn setup(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Response> {
    reader(&app, &h)?;
    same_origin(&h)?;
    let browser = app.browser.try_lock().map_err(|_| BUSY)?;
    browser.open_home().await?;
    let mut random = [0u8; 32];
    getrandom::fill(&mut random)
        .map_err(|_| Problem(StatusCode::INTERNAL_SERVER_ERROR, "Cannot start sign-in."))?;
    let ticket = format!("{:x}", Sha256::digest(random));
    *app.desktop.lock().await = Some((ticket.clone(), Instant::now() + Duration::from_secs(600)));
    Ok(([(header::SET_COOKIE, format!("even_desktop={ticket}; Path=/desktop/; HttpOnly; Secure; SameSite=Strict; Max-Age=600"))], StatusCode::NO_CONTENT).into_response())
}

async fn desktop_auth(State(app): State<Arc<App>>, h: HeaderMap) -> Result<StatusCode> {
    reader(&app, &h)?;
    if h.contains_key(header::ORIGIN) || h.contains_key("x-desktop-upgrade") {
        same_origin(&h)?;
    }
    let current = app.desktop.lock().await;
    if current.as_ref().is_some_and(|(ticket, until)| {
        Instant::now() < *until && matches(cookie(&h, "even_desktop"), ticket)
    }) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(Problem(
            StatusCode::FORBIDDEN,
            "Start sign-in again in phone settings.",
        ))
    }
}

async fn following(State(app): State<Arc<App>>, h: HeaderMap) -> Result<Json<Value>> {
    reader(&app, &h)?;
    same_origin(&h)?;
    let browser = app.browser.try_lock().map_err(|_| BUSY)?;
    let posts = browser.following().await?;
    Ok(Json(json!({ "posts": posts })))
}

#[tokio::main]
async fn main() {
    let key = env::var("PAIR_KEY").expect("PAIR_KEY is required");
    assert!(
        key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()),
        "PAIR_KEY must be a random 64-character hex string"
    );
    if env::args().nth(1).as_deref() == Some("pair") {
        let base = env::args()
            .nth(2)
            .expect("pair requires the server's public HTTPS origin");
        let url = reqwest::Url::parse(&base).expect("invalid server URL");
        assert!(
            url.scheme() == "https"
                && url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/"
                && url.query().is_none()
                && url.fragment().is_none(),
            "use an HTTPS origin"
        );
        let link = format!("{url}#pair={key}");
        let code = QrCode::new(link.as_bytes()).unwrap();
        println!("In the Even phone app, open Even Hub in Developer Mode and scan this private pairing QR.\n{}\nPrivate setup link (also works in a phone browser):\n{link}", code.render::<Dense1x2>().dark_color(Dense1x2::Light).light_color(Dense1x2::Dark).build());
        return;
    }
    let app = Arc::new(App {
        reader: format!("{:x}", Sha256::digest(format!("even-x/reader/{key}"))),
        key,
        desktop: Mutex::new(None),
        browser: Mutex::new(Browser::new()),
    });
    let routes = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/api/status", get(status))
        .route("/api/pair", post(pair))
        .route("/api/setup", post(setup))
        .route("/api/following", post(following))
        .route("/internal/desktop", get(desktop_auth))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(app);
    let listener = tokio::net::TcpListener::bind(
        env::var("LISTEN_ADDR").unwrap_or_else(|_| "127.0.0.1:8788".into()),
    )
    .await
    .expect("bind HTTP listener");
    axum::serve(listener, routes).await.unwrap();
}
