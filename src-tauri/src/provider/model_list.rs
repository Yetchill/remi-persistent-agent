//! Read-only model discovery. Only model identifiers and names cross the WebView bridge.
use std::{collections::HashSet, time::Duration};

use reqwest::{Client, StatusCode, Url};
use serde::Serialize;
use serde_json::Value;
use tauri::{State, WebviewWindow};

use crate::{provider::ProviderConfig, state::AppState};

const MAX_BODY: usize = 4 * 1024 * 1024;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteModel {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

// Accept either a base URL or a complete OpenAI-compatible endpoint.
pub fn api_base(raw: &str) -> Result<Url, String> {
    let mut url = Url::parse(raw.trim())
        .map_err(|_| "请输入完整的接口地址，例如 https://api.openai.com/v1")?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("请填写 HTTP 或 HTTPS 接口地址，不要在地址中加入凭证、查询参数或片段。".into());
    }
    let path = url.path().trim_end_matches('/');
    let base = path
        .strip_suffix("/chat/completions")
        .or_else(|| path.strip_suffix("/models"))
        .unwrap_or(path)
        .trim_end_matches('/');
    let normalized = if base.is_empty() && url.host_str() == Some("api.openai.com") {
        "/v1/".to_owned()
    } else {
        format!("{base}/")
    };
    url.set_path(&normalized);
    Ok(url)
}

pub fn check_saved_endpoint(saved: &ProviderConfig, base: &Url) -> Result<(), String> {
    if saved.provider_type != "openai-compatible" || api_base(&saved.base_url)? != *base {
        return Err("已保存的密钥只用于原接口。更换地址前请先移除密钥，或添加新服务商。".into());
    }
    Ok(())
}

pub fn require_settings(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "settings-window" {
        return Err("请在「模型连接」中操作。".into());
    }
    Ok(())
}

fn text<'a>(row: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .filter_map(|key| row.get(*key)?.as_str())
        .map(str::trim)
        .find(|s| !s.is_empty() && s.len() <= 512 && !s.chars().any(char::is_control))
}

pub fn models(rows: &[Value], codex: bool) -> Vec<RemoteModel> {
    let mut seen = HashSet::new();
    let mut result: Vec<_> = rows
        .iter()
        .filter_map(|row| {
            if row.get("hidden").and_then(Value::as_bool) == Some(true) {
                return None;
            }
            if codex
                && row
                    .get("inputModalities")
                    .and_then(Value::as_array)
                    .is_some_and(|m| !m.is_empty() && !m.iter().any(|v| v == "text"))
            {
                return None;
            }
            let id = if codex {
                text(row, &["model", "id"])
            } else {
                text(row, &["id", "model_id", "model", "model_name", "name"])
                    .or_else(|| row.as_str().map(str::trim))
            }?;
            if id.is_empty()
                || id.len() > 512
                || id.chars().any(char::is_control)
                || !seen.insert(id)
            {
                return None;
            }
            Some(RemoteModel {
                id: id.to_owned(),
                name: text(row, &["displayName", "display_name", "name"])
                    .unwrap_or(id)
                    .to_owned(),
                is_default: row
                    .get("isDefault")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            })
        })
        .collect();
    if codex {
        result.sort_by_key(|m| !m.is_default);
    } else {
        result.sort_by_cached_key(|m| m.id.to_lowercase());
    }
    result
}

fn rows(value: &Value) -> Result<&[Value], String> {
    value["data"]
        .as_array()
        .or_else(|| value["models"].as_array())
        .or_else(|| value.pointer("/output/models").and_then(Value::as_array))
        .or_else(|| value.as_array())
        .map(Vec::as_slice)
        .ok_or_else(|| "服务商返回的模型列表格式不兼容，可手动填写模型 ID。".into())
}

// Rebuild pagination on the original endpoint. Never forward a key to a URL in the response.
fn next_page(
    endpoint: &Url,
    page: &Value,
    batch: &[Value],
    received: usize,
) -> Result<Option<Url>, String> {
    let mut url = endpoint.clone();
    if let Some(cursor) = text(page, &["next_cursor", "nextCursor"]) {
        url.query_pairs_mut().append_pair("cursor", cursor);
    } else if page["has_more"] == true {
        let last = text(page, &["last_id"])
            .or_else(|| text(batch.last()?, &["id"]))
            .ok_or("服务商未提供下一页的模型标识。")?;
        url.query_pairs_mut().append_pair("after", last);
    } else if let Some(output) = page
        .get("output")
        .filter(|o| o["total"].as_u64().unwrap_or(0) > received as u64)
    {
        let n = output["page_no"].as_u64().unwrap_or(1).saturating_add(1);
        url.query_pairs_mut().append_pair("page_no", &n.to_string());
        if let Some(size) = output["page_size"].as_u64() {
            url.query_pairs_mut()
                .append_pair("page_size", &size.to_string());
        }
    } else {
        return Ok(None);
    }
    Ok(Some(url))
}

fn http_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "获取模型超时，请稍后重试。"
    } else {
        "无法连接服务商，请检查接口地址和网络。"
    }
    .into()
}

pub async fn fetch(
    client: &Client,
    base: &Url,
    key: Option<&str>,
) -> Result<Vec<RemoteModel>, String> {
    tokio::time::timeout(Duration::from_secs(25), async {
        let mut endpoint = base.join("models").map_err(|_| "无法生成模型列表地址。")?;
        let mut all = Vec::new();
        let mut received = 0;
        let mut seen = HashSet::new();
        let mut url = endpoint.clone();
        loop {
            if !seen.insert(url.clone()) || seen.len() > 100 {
                return Err("服务商的模型分页异常，无法读取完整目录。".into());
            }
            let response = fetch_page(client, url, key).await?;
            let page = match response {
                Some(page) => page,
                None if seen.len() == 1
                    && base.path() == "/compatible-mode/v1/"
                    && base.host_str().is_some_and(|h| {
                        h == "dashscope.aliyuncs.com" || h.ends_with(".maas.aliyuncs.com")
                    }) =>
                {
                    endpoint = base
                        .join("/api/v1/models")
                        .map_err(|_| "无效的模型列表地址。")?;
                    url = endpoint.clone();
                    continue;
                }
                None => {
                    return Err(
                        "服务商未提供此模型列表，请检查接口地址（如 /v1），或手动添加模型。".into(),
                    );
                }
            };
            let batch = rows(&page)?;
            received += batch.len();
            let next = next_page(&endpoint, &page, batch, received)?;
            if (batch.is_empty() && next.is_some()) || received > 20_000 {
                return Err("模型列表异常或过大，请手动添加。".into());
            }
            all.extend(models(batch, false));
            let Some(next) = next else { break };
            url = next;
        }
        all.sort_by_cached_key(|model| model.id.to_lowercase());
        let mut known = HashSet::new();
        all.retain(|model| known.insert(model.id.clone()));
        if all.is_empty() && received > 0 {
            return Err("没有可识别的模型 ID，请检查接口或手动添加。".into());
        }
        Ok(all)
    })
    .await
    .map_err(|_| "获取模型超时，请稍后重试。")?
}

async fn fetch_page(client: &Client, url: Url, key: Option<&str>) -> Result<Option<Value>, String> {
    let mut request = client
        .get(url)
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(15));
    if let Some(key) = key {
        request = request.bearer_auth(key);
    }
    let mut response = request.send().await.map_err(http_error)?;
    match response.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            return Err("密钥无效或没有列出模型的权限，请检查 API Key。".into());
        }
        StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED => {
            return Ok(None);
        }
        StatusCode::TOO_MANY_REQUESTS => return Err("服务商限制了请求频率，请稍后刷新。".into()),
        status if status.is_redirection() => {
            return Err("接口返回了重定向，请直接填写最终地址。".into());
        }
        status if !status.is_success() => {
            return Err(format!(
                "获取模型失败（HTTP {}），可稍后刷新或手动添加。",
                status.as_u16()
            ));
        }
        _ => {}
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(http_error)? {
        if body.len() + chunk.len() > MAX_BODY {
            return Err("模型列表过大，请手动添加模型。".into());
        }
        body.extend_from_slice(&chunk);
    }
    let value =
        serde_json::from_slice(&body).map_err(|_| "接口没有返回 JSON 模型列表，请检查地址。")?;
    Ok(Some(value))
}

#[tauri::command]
pub async fn list_provider_models(
    window: WebviewWindow,
    state: State<'_, AppState>,
    provider_id: String,
    base_url: String,
    api_key: Option<String>,
) -> Result<Vec<RemoteModel>, String> {
    require_settings(&window)?;
    let base = api_base(&base_url)?;
    let key = match api_key.filter(|key| !key.trim().is_empty()) {
        Some(key) => Some(key.trim().to_owned()),
        None => {
            let store = state.providers()?;
            if let Some(saved) = store
                .providers
                .iter()
                .find(|p| p.id == provider_id && p.credential_configured)
            {
                check_saved_endpoint(saved, &base)?;
                state.credentials.get_for_provider(&provider_id)?
            } else {
                None
            }
        }
    };
    fetch(&state.http, &base, key.as_deref()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn model_urls_accept_base_and_full_completion_paths() {
        for base in [
            "https://example.com/v1",
            "https://example.com/v1/",
            "https://example.com/v1/models",
            "https://example.com/v1/chat/completions/",
        ] {
            assert_eq!(
                api_base(base).unwrap().join("models").unwrap().as_str(),
                "https://example.com/v1/models"
            );
        }
        assert_eq!(api_base("https://api.openai.com").unwrap().path(), "/v1/");
        assert_eq!(api_base("https://api.deepseek.com").unwrap().path(), "/");
        assert_eq!(
            api_base("http://localhost:11434/v1/").unwrap().path(),
            "/v1/"
        );
        for bad in [
            "",
            "file:///tmp/test",
            "https://user:key@foo.test/v1",
            "https://foo.test?token=secret",
            "https://foo.test/v1#x",
        ] {
            assert!(api_base(bad).is_err());
        }
    }

    #[test]
    fn saved_keys_cannot_be_reused_for_another_origin_or_path() {
        let saved = ProviderConfig {
            id: "p".into(),
            display_name: "Example".into(),
            provider_type: "openai-compatible".into(),
            base_url: "https://example.test/v1".into(),
            enabled: true,
            credential_configured: true,
            models: vec![],
        };
        assert!(
            check_saved_endpoint(
                &saved,
                &api_base("https://example.test/v1/chat/completions").unwrap()
            )
            .is_ok()
        );
        for raw in [
            "https://example.test/v2",
            "http://example.test/v1",
            "https://example.test.elsewhere.test/v1",
            "https://example.test:8080/v1",
        ] {
            assert!(check_saved_endpoint(&saved, &api_base(raw).unwrap()).is_err());
        }
    }

    #[test]
    fn lists_deduplicate_trim_and_drop_unrelated_response_fields() {
        let value = json!({"data":[{"id":" beta ","display_name":"Beta","other":"private"},{"id":"beta"},{"id":" "},null,{"id":"alpha"}]});
        let listed = models(rows(&value).unwrap(), false);
        assert_eq!(
            listed.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["alpha", "beta"]
        );
        assert_eq!(listed[1].name, "Beta");
        assert!(!serde_json::to_string(&listed).unwrap().contains("private"));
        for wrapped in [
            json!(["foo"]),
            json!({"models":[{"name":"foo"}]}),
            json!({"output":{"models":[{"model_name":"foo"}]}}),
        ] {
            assert_eq!(models(rows(&wrapped).unwrap(), false)[0].id, "foo");
        }
        assert!(rows(&json!({"error":"service error"})).is_err());
        assert!(rows(&json!({"data":[]})).unwrap().is_empty());
    }

    #[test]
    fn pagination_preserves_the_request_origin_and_escapes_cursors() {
        let origin = Url::parse("https://example.com/v1/models").unwrap();
        let page = json!({"data":[{"id":"a+b"}],"has_more":true});
        let after = next_page(&origin, &page, rows(&page).unwrap(), 1)
            .unwrap()
            .unwrap();
        assert_eq!(after.as_str(), "https://example.com/v1/models?after=a%2Bb");
        let cursor = json!({"next_cursor":"https://other.test/x?a=b"});
        let next = next_page(&origin, &cursor, &[], 3).unwrap().unwrap();
        assert_eq!(next.host_str(), Some("example.com"));
        assert_eq!(
            next.query_pairs().next().unwrap().1,
            "https://other.test/x?a=b"
        );
        let output = json!({"output":{"total":48,"page_no":1,"page_size":20}});
        assert_eq!(
            next_page(&origin, &output, &[], 20)
                .unwrap()
                .unwrap()
                .query(),
            Some("page_no=2&page_size=20")
        );
        assert!(next_page(&origin, &output, &[], 48).unwrap().is_none());
    }

    #[test]
    fn codex_uses_invocation_slug_and_only_visible_text_models() {
        let input = json!([
            {"id":"image","inputModalities":["image"]},
            {"id":"retired","hidden":true},
            {"id":"visible","model":"model-x"},
            {"model":"main","displayName":"Chat","isDefault":true,"inputModalities":["text"]}
        ]);
        let result = models(input.as_array().unwrap(), true);
        assert_eq!(result.len(), 2);
        assert_eq!((&*result[0].id, &*result[0].name), ("main", "Chat"));
        assert_eq!(result[1].id, "model-x");
    }
}
