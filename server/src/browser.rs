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
const TIMED_OUT: Problem = Problem(
    StatusCode::GATEWAY_TIMEOUT,
    "The private browser timed out. Retry in a moment.",
);
const OPERATION_TIMEOUT: Duration = Duration::from_secs(40);
const HOME: &str = "https://x.com/home";

pub struct Browser {
    client: Client,
    base_url: String,
    api_key: String,
    operation_timeout: Duration,
}

impl Browser {
    pub fn new() -> Self {
        Self {
            operation_timeout: OPERATION_TIMEOUT,
            client: Client::builder()
                .timeout(Duration::from_secs(45))
                .build()
                .unwrap(),
            base_url: std::env::var("CAMOFOX_URL").unwrap_or_else(|_| "http://browser:9377".into()),
            api_key: std::env::var("CAMOFOX_API_KEY").unwrap_or_default(),
        }
    }

    async fn request(&self, method: Method, path: &str, data: Option<Value>) -> Result<Value> {
        let request = self
            .client
            .request(
                method,
                format!("{}{path}", self.base_url.trim_end_matches('/')),
            )
            .bearer_auth(&self.api_key);
        let request = if let Some(data) = data {
            request.json(&data)
        } else {
            request
        };
        let response = request.send().await.map_err(|_| UNAVAILABLE)?;
        if !response.status().is_success() {
            return Err(UNAVAILABLE);
        }
        response.json().await.map_err(|_| UNAVAILABLE)
    }

    async fn home_tab(&self) -> Result<String> {
        // Stable user/group identifiers reattach after API restarts and let
        // Camofox's persistence plugin restore the same user's login.
        let status = self
            .request(Method::GET, "/tabs?userId=even-x", None)
            .await?;
        let tabs = status["tabs"].as_array().ok_or(UNAVAILABLE)?;
        if let Some(tab) = tabs.iter().find(|tab| tab["listItemId"] == "following") {
            let id = tab["tabId"].as_str().ok_or(UNAVAILABLE)?;
            self.request(
                Method::POST,
                &format!("/tabs/{id}/navigate"),
                Some(json!({"userId":"even-x","url":HOME})),
            )
            .await?;
            return Ok(id.to_owned());
        }
        let tab = self
            .request(
                Method::POST,
                "/tabs",
                Some(json!({
                    "userId":"even-x", "sessionKey":"following", "url":HOME
                })),
            )
            .await?;
        tab["tabId"].as_str().map(str::to_owned).ok_or(UNAVAILABLE)
    }

    pub async fn open_home(&self) -> Result<String> {
        self.bounded("open_home", async {
            let id = self.open_home_inner().await?;
            // Health probes and popups can obscure the API-controlled X tab.
            self.request(
                Method::POST,
                &format!("/tabs/{id}/activate"),
                Some(json!({"userId":"even-x"})),
            )
            .await?;
            Ok(id)
        })
        .await
    }

    async fn open_home_inner(&self) -> Result<String> {
        let id = self.home_tab().await?;
        self.request(
            Method::POST,
            &format!("/tabs/{id}/viewport"),
            Some(json!({
                "userId":"even-x", "width":412, "height":640
            })),
        )
        .await?;
        Ok(id)
    }

    pub async fn following(&self) -> Result<Value> {
        self.bounded("following", self.following_inner()).await
    }

    async fn bounded<T>(
        &self,
        operation: &str,
        future: impl std::future::Future<Output = Result<T>>,
    ) -> Result<T> {
        tokio::time::timeout(self.operation_timeout, future)
            .await
            .map_err(|_| {
                eprintln!(
                    "browser operation={operation} timed out after {}ms",
                    self.operation_timeout.as_millis()
                );
                TIMED_OUT
            })?
    }

    async fn following_inner(&self) -> Result<Value> {
        // One budget includes tab lookup, navigation, viewport, and every poll.
        let id = self.open_home_inner().await?;
        let until = Instant::now() + Duration::from_secs(18);
        loop {
            let page = self
                .request(
                    Method::POST,
                    &format!("/tabs/{id}/evaluate"),
                    Some(json!({"userId":"even-x", "expression":format!("(() => {{\n{}\n}})()", include_str!("following.js"))})),
                )
                .await?;
            let page = page.get("result").ok_or(UNAVAILABLE)?;
            match page["state"].as_str() {
                Some("ready") => {
                    // Keep the phone sign-in tab alive. Camofox checkpoints storage
                    // on session teardown and graceful server shutdown.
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
