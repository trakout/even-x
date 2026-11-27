use crate::{Problem, Result};
use axum::http::StatusCode;
use reqwest::{Client, Method};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

#[cfg(test)]
mod tests;

const UNAVAILABLE: Problem = Problem(
    StatusCode::SERVICE_UNAVAILABLE,
    "The private browser is unavailable. Retry in a moment.",
);
const SIGN_IN: Problem = Problem(
    StatusCode::PRECONDITION_REQUIRED,
    "Open X sign-in in phone settings, then refresh Following.",
);
const NOT_READY: Problem = Problem(
    StatusCode::BAD_GATEWAY,
    "Following did not finish loading. Check X in phone settings, then retry.",
);
const HOME: &str = "https://x.com/home";

pub struct Browser {
    client: Client,
    grid: String,
}

impl Browser {
    pub fn new() -> Self {
        Self {
            client: Client::builder()
                .timeout(Duration::from_secs(45))
                .build()
                .unwrap(),
            grid: std::env::var("WEBDRIVER_URL").unwrap_or_else(|_| "http://browser:4444".into()),
        }
    }

    async fn request(&self, method: Method, path: &str, data: Option<Value>) -> Result<Value> {
        let request = self.client.request(method, format!("{}{path}", self.grid));
        let request = if let Some(data) = data {
            request.json(&data)
        } else {
            request
        };
        let response = request.send().await.map_err(|_| UNAVAILABLE)?;
        if !response.status().is_success() {
            return Err(UNAVAILABLE);
        }
        let body: Value = response.json().await.map_err(|_| UNAVAILABLE)?;
        body.get("value").cloned().ok_or(UNAVAILABLE)
    }

    async fn session(&self) -> Result<String> {
        // This grid has exactly one slot. Reattach when the API container restarts.
        let status = self.request(Method::GET, "/status", None).await?;
        if let Some(nodes) = status["nodes"].as_array() {
            for slot in nodes.iter().filter_map(|n| n["slots"].as_array()).flatten() {
                if let Some(id) = slot["session"]["sessionId"].as_str() {
                    return Ok(id.to_owned());
                }
            }
        }
        let session = self.request(Method::POST, "/session", Some(json!({"capabilities":{"alwaysMatch":{
            "browserName":"chrome", "pageLoadStrategy":"eager",
            "timeouts":{"pageLoad":30000},
            "goog:chromeOptions":{"args":["--user-data-dir=/home/seluser/even-x-profile","--lang=en-US","--start-maximized"],
                                  "prefs":{"intl.accept_languages":"en-US,en","credentials_enable_service":false,"profile.password_manager_enabled":false}}
        }}}))).await?;
        session["sessionId"]
            .as_str()
            .map(str::to_owned)
            .ok_or(UNAVAILABLE)
    }

    pub async fn open_home(&self) -> Result<String> {
        let id = self.session().await?;
        self.request(
            Method::POST,
            &format!("/session/{id}/url"),
            Some(json!({"url":HOME})),
        )
        .await?;
        Ok(id)
    }

    pub async fn following(&self) -> Result<Value> {
        let id = self.open_home().await?;
        let until = Instant::now() + Duration::from_secs(18);
        loop {
            let page = self
                .request(
                    Method::POST,
                    &format!("/session/{id}/execute/sync"),
                    Some(json!({"script":include_str!("following.js"),"args":[]})),
                )
                .await?;
            match page["state"].as_str() {
                Some("ready") => {
                    // A normal Chromium exit flushes the persistent profile and
                    // frees its memory between glasses refreshes.
                    let _ = self
                        .request(Method::DELETE, &format!("/session/{id}"), None)
                        .await;
                    return Ok(page["posts"].clone());
                }
                Some("login") => return Err(SIGN_IN),
                Some("wait") if Instant::now() < until => {
                    tokio::time::sleep(Duration::from_millis(400)).await
                }
                _ => return Err(NOT_READY),
            }
        }
    }
}
