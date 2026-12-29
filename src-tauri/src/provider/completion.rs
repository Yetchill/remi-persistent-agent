//! Resolve the active model, send a request and record only the configured trace detail.
use super::{active_provider_request, api_base, codex};
use crate::{state::AppState, timestamp_ms, trace::LlmCallTrace};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Instant;
use tauri::State;
use uuid::Uuid;

pub(super) fn completion_endpoint(base_url: &str) -> Result<reqwest::Url, String> {
    api_base(base_url)?
        .join("chat/completions")
        .map_err(|_| "接口地址无效。".into())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct LlmMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmRequest {
    pub event_id: String,
    pub event_type: String,
    pub messages: Vec<LlmMessage>,
    pub trace_metadata: Option<Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmResponse {
    pub content: String,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
}

#[tauri::command]
pub async fn complete_llm(
    state: State<'_, AppState>,
    request: LlmRequest,
) -> Result<LlmResponse, String> {
    let heartbeat_request = request.event_type == "AGENT_HEARTBEAT";
    let (provider, model, api_key) = {
        let store = state.providers()?;
        active_provider_request(&store, &state.credentials)?
    };

    let body = json!({
        "model": model.model_id,
        "messages": request.messages
    });
    let log_bodies = state.log_bodies.load(std::sync::atomic::Ordering::Relaxed);
    let request_json = if log_bodies {
        json!({ "backendRequest": body, "traceMetadata": request.trace_metadata }).to_string()
    } else {
        "{}".to_owned()
    };
    let started = Instant::now();
    let timestamp = timestamp_ms();
    if heartbeat_request {
        state.heartbeat.record_provider_request(timestamp);
    }
    let mut response_status = None;
    let result = async {
        if provider.provider_type == "codex" {
            let answer = codex::complete(&model.model_id, &request.messages).await?;
            let raw = if log_bodies {
                json!(answer).to_string()
            } else {
                String::new()
            };
            return Ok((
                answer.content,
                answer.input_tokens,
                answer.output_tokens,
                raw,
            ));
        }
        let mut http_request = state
            .http
            .post(completion_endpoint(&provider.base_url)?)
            .json(&body);
        if let Some(api_key) = api_key {
            http_request = http_request.bearer_auth(api_key);
        }
        let response = http_request
            .send()
            .await
            .map_err(|error| error.without_url().to_string())?;
        let status = response.status();
        response_status = Some(status.as_u16());
        let response_text = response
            .text()
            .await
            .map_err(|error| error.without_url().to_string())?;
        if !status.is_success() {
            return Err(format!("Provider returned {status}"));
        }
        let value: Value =
            serde_json::from_str(&response_text).map_err(|error| error.to_string())?;
        let content = value["choices"][0]["message"]["content"]
            .as_str()
            .ok_or_else(|| "Provider response has no text content".to_string())?
            .to_string();
        Ok((
            content,
            value["usage"]["prompt_tokens"].as_i64(),
            value["usage"]["completion_tokens"].as_i64(),
            response_text,
        ))
    }
    .await;

    if heartbeat_request {
        state.heartbeat.record_provider_response(
            timestamp_ms(),
            response_status,
            result.as_ref().err().cloned(),
        );
    }

    let latency_ms = started.elapsed().as_millis() as i64;
    let (response_json, input_tokens, output_tokens, success, error) = match &result {
        Ok((_, input, output, raw)) => {
            (log_bodies.then(|| raw.clone()), *input, *output, true, None)
        }
        Err(error) => (None, None, None, false, Some(error.clone())),
    };
    state
        .database
        .insert_llm_call(&LlmCallTrace {
            id: Uuid::new_v4().to_string(),
            event_id: request.event_id,
            provider: provider.display_name,
            model: model.model_id,
            event_type: request.event_type,
            timestamp,
            request_json,
            response_json,
            input_tokens,
            output_tokens,
            latency_ms,
            success,
            error,
        })
        .map_err(|error| error.to_string())?;

    result.map(|(content, input_tokens, output_tokens, _)| LlmResponse {
        content,
        input_tokens,
        output_tokens,
    })
}
