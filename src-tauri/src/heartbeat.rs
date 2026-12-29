use crate::{scheduler, timestamp_ms};
use std::{sync::Mutex, thread, time::Duration};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::{state::AppState, trace::ActionTrace};

const RUN_AGENT_HEARTBEAT_EVENT: &str = "run-agent-heartbeat";
const SCHEDULER_POLL_MS: u64 = 1_000;
const NORMAL_MIN_INTERVAL_SECONDS: i64 = 600;
const DEV_MIN_INTERVAL_SECONDS: i64 = 10;
// The longest setting is four hours with a 1.5x low-frequency multiplier.
const MAX_COOLDOWN_MS: i64 = 6 * 60 * 60_000;
const RECENT_USER_WINDOW_MS: i64 = 5 * 60_000;

fn random_unit(now: i64) -> f64 {
    let mut value = now as u64 ^ 0x9e37_79b9_7f4a_7c15;
    value ^= value >> 12;
    value ^= value << 25;
    value ^= value >> 27;
    (value.wrapping_mul(0x2545_f491_4f6c_dd1d) as f64) / (u64::MAX as f64)
}

pub(crate) fn next_delay_ms(interval_seconds: i64, unit: f64, dev_mode: bool) -> i64 {
    let minimum = if cfg!(debug_assertions) && dev_mode {
        DEV_MIN_INTERVAL_SECONDS
    } else {
        NORMAL_MIN_INTERVAL_SECONDS
    };
    let base_ms = interval_seconds.max(minimum) * 1_000;
    let bounded = unit.clamp(0.0, 1.0);
    let jittered = (base_ms as f64 * (0.75 + bounded * 0.5)).round() as i64;
    if cfg!(debug_assertions) && dev_mode {
        jittered.clamp(10_000, 30_000)
    } else {
        jittered
    }
}

fn scheduled_gate_mode(_accelerated: bool) -> &'static str {
    "production"
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatDiagnostics {
    pub enabled: bool,
    pub scheduler_running: bool,
    pub scheduler_started_at: Option<i64>,
    pub next_heartbeat_at: Option<i64>,
    pub last_tick_at: Option<i64>,
    pub last_result: Option<String>,
    pub last_block_reason: Option<String>,
    pub last_agent_decision: Option<String>,
    pub last_proactive_message: Option<String>,
    pub cooldown_remaining_ms: i64,
    pub quiet_hours_enabled: bool,
    pub quiet_hours_start: String,
    pub quiet_hours_end: String,
    pub do_not_disturb: bool,
    pub proactive_messages_this_hour: usize,
    pub last_provider_error: Option<String>,
    pub last_bubble_emitted_at: Option<i64>,
    pub last_bubble_received_at: Option<i64>,
    pub last_runtime_error: Option<String>,
    pub in_flight: bool,
    pub dev_mode: bool,
    pub proactive_interaction_enabled: bool,
    pub last_gate_mode: Option<String>,
    pub last_gate_allowed: Option<bool>,
    pub last_trigger_source: Option<String>,
    pub recent_interaction_remaining_ms: i64,
    pub last_provider_request_at: Option<i64>,
    pub last_provider_response_at: Option<i64>,
    pub last_provider_http_status: Option<u16>,
    pub last_bubble_rendered_at: Option<i64>,
    pub last_bubble_visible: Option<bool>,
    pub last_bubble_suppressed_at: Option<i64>,
    pub gate_status: String,
    pub provider_status: String,
    pub decision_status: String,
    pub bubble_status: String,
    #[serde(skip)]
    config_signature: Option<(bool, i64, bool)>,
    #[serde(skip)]
    in_flight_since: Option<i64>,
    #[serde(skip)]
    current_event_id: Option<String>,
}

pub struct HeartbeatState {
    pub wake: scheduler::Wake,
    diagnostics: Mutex<HeartbeatDiagnostics>,
}

impl HeartbeatState {
    pub fn new() -> Self {
        let diagnostics = HeartbeatDiagnostics {
            gate_status: "N/A".to_string(),
            provider_status: "NOT_CALLED".to_string(),
            decision_status: "N/A".to_string(),
            bubble_status: "NOT_EMITTED".to_string(),
            ..HeartbeatDiagnostics::default()
        };
        Self {
            diagnostics: Mutex::new(diagnostics),
            wake: scheduler::Wake::default(),
        }
    }

    pub fn record_provider_request(&self, timestamp: i64) {
        if let Ok(mut diagnostics) = self.diagnostics.lock() {
            diagnostics.last_provider_request_at = Some(timestamp);
            diagnostics.last_provider_response_at = None;
            diagnostics.last_provider_http_status = None;
            diagnostics.last_provider_error = None;
            diagnostics.provider_status = "NOT_CALLED".to_string();
        }
    }

    pub fn record_provider_response(
        &self,
        timestamp: i64,
        http_status: Option<u16>,
        error: Option<String>,
    ) {
        if let Ok(mut diagnostics) = self.diagnostics.lock() {
            diagnostics.last_provider_response_at = Some(timestamp);
            diagnostics.last_provider_http_status = http_status;
            diagnostics.last_provider_error = error;
            diagnostics.provider_status = if diagnostics.last_provider_error.is_none()
                && http_status.is_none_or(|status| (200..300).contains(&status))
            {
                "SUCCESS".to_string()
            } else {
                "ERROR".to_string()
            };
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatStageUpdate {
    pub stage: String,
    pub event_id: Option<String>,
    pub timestamp: Option<i64>,
    pub result: Option<String>,
    pub reason: Option<String>,
    pub decision: Option<String>,
    pub message: Option<String>,
    pub error: Option<String>,
    pub gate_mode: Option<String>,
    pub trigger_source: Option<String>,
    pub allowed: Option<bool>,
    pub visible: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScheduledHeartbeatPayload {
    source: &'static str,
    gate_mode: &'static str,
    scheduled_at: i64,
}

pub fn start_scheduler(app: AppHandle) {
    let changes = app.state::<AppState>().heartbeat.wake.subscribe();
    thread::spawn(move || {
        {
            let state = app.state::<AppState>();
            if let Ok(mut diagnostics) = state.heartbeat.diagnostics.lock() {
                diagnostics.scheduler_running = true;
                diagnostics.scheduler_started_at = Some(timestamp_ms());
            }
        }

        loop {
            let now = timestamp_ms();
            let settings = match app.state::<AppState>().database.get_app_settings() {
                Ok(settings) => settings,
                Err(error) => {
                    if let Ok(mut diagnostics) =
                        app.state::<AppState>().heartbeat.diagnostics.lock()
                    {
                        diagnostics.last_runtime_error = Some(error.to_string());
                    }
                    thread::sleep(Duration::from_millis(SCHEDULER_POLL_MS));
                    continue;
                }
            };

            let dev_mode = cfg!(debug_assertions) && settings.heartbeat_dev_mode;
            let signature = (
                settings.agent_heartbeat,
                settings.agent_heartbeat_interval_seconds,
                dev_mode,
            );
            let mut dispatch = false;
            let delay;
            {
                let state = app.state::<AppState>();
                let Ok(mut diagnostics) = state.heartbeat.diagnostics.lock() else {
                    thread::sleep(Duration::from_millis(SCHEDULER_POLL_MS));
                    continue;
                };
                diagnostics.enabled = settings.agent_heartbeat;
                diagnostics.dev_mode = dev_mode;
                diagnostics.do_not_disturb = settings.do_not_disturb;
                diagnostics.quiet_hours_enabled = settings.quiet_hours_enabled;
                diagnostics.quiet_hours_start = settings.quiet_hours_start.clone();
                diagnostics.quiet_hours_end = settings.quiet_hours_end.clone();

                if diagnostics.config_signature.as_ref() != Some(&signature) {
                    diagnostics.config_signature = Some(signature);
                    diagnostics.next_heartbeat_at = None;
                }
                if !settings.agent_heartbeat {
                    diagnostics.next_heartbeat_at = None;
                } else if diagnostics.in_flight {
                    let timeout_ms = if dev_mode { 60_000 } else { 5 * 60_000 };
                    if diagnostics
                        .in_flight_since
                        .is_some_and(|started| now - started > timeout_ms)
                    {
                        diagnostics.in_flight = false;
                        diagnostics.in_flight_since = None;
                        diagnostics.last_result = Some("FAILED".to_string());
                        diagnostics.last_runtime_error =
                            Some("heartbeat_runtime_timeout".to_string());
                    }
                } else if diagnostics.next_heartbeat_at.is_none() {
                    diagnostics.next_heartbeat_at = Some(
                        now + next_delay_ms(
                            settings.agent_heartbeat_interval_seconds,
                            random_unit(now),
                            dev_mode,
                        ),
                    );
                } else if diagnostics
                    .next_heartbeat_at
                    .is_some_and(|next| now >= next)
                {
                    diagnostics.next_heartbeat_at = None;
                    diagnostics.last_tick_at = Some(now);
                    diagnostics.last_result = Some("DISPATCHED".to_string());
                    diagnostics.last_block_reason = None;
                    diagnostics.in_flight = true;
                    diagnostics.in_flight_since = Some(now);
                    dispatch = true;
                }
                delay = if diagnostics.in_flight {
                    SCHEDULER_POLL_MS
                } else {
                    scheduler::wait_ms(now, diagnostics.next_heartbeat_at)
                };
            }

            if dispatch
                && let Err(error) = app.emit_to(
                    "pet-window",
                    RUN_AGENT_HEARTBEAT_EVENT,
                    ScheduledHeartbeatPayload {
                        source: "scheduler",
                        gate_mode: scheduled_gate_mode(dev_mode),
                        scheduled_at: now,
                    },
                )
                && let Ok(mut diagnostics) = app.state::<AppState>().heartbeat.diagnostics.lock()
            {
                diagnostics.in_flight = false;
                diagnostics.in_flight_since = None;
                diagnostics.last_result = Some("FAILED".to_string());
                diagnostics.last_runtime_error = Some(error.to_string());
            }
            scheduler::wait(&changes, delay);
        }
    });
}

#[tauri::command]
pub fn report_heartbeat_stage(
    state: State<'_, AppState>,
    update: HeartbeatStageUpdate,
) -> Result<(), String> {
    let now = update.timestamp.unwrap_or_else(timestamp_ms);
    let suppression_reason = update.reason.clone();
    let trace_payload = serde_json::json!({
        "stage": &update.stage,
        "result": &update.result,
        "reason": &update.reason,
        "gateMode": &update.gate_mode,
        "triggerSource": &update.trigger_source,
        "allowed": &update.allowed,
        "visible": &update.visible,
    })
    .to_string();
    let mut diagnostics = state
        .heartbeat
        .diagnostics
        .lock()
        .map_err(|_| "Heartbeat diagnostics lock poisoned".to_string())?;
    match update.stage.as_str() {
        "runtime_started" => {
            diagnostics.current_event_id = update.event_id.clone();
            diagnostics.last_tick_at = Some(now);
            diagnostics.in_flight = true;
            diagnostics.in_flight_since = Some(now);
            diagnostics.last_result = Some("EVALUATING".to_string());
            diagnostics.last_block_reason = None;
            diagnostics.last_agent_decision = None;
            diagnostics.last_runtime_error = None;
            diagnostics.last_gate_mode = update.gate_mode.clone();
            diagnostics.last_trigger_source = update.trigger_source.clone();
            diagnostics.last_gate_allowed = None;
            diagnostics.last_provider_request_at = None;
            diagnostics.last_provider_response_at = None;
            diagnostics.last_provider_http_status = None;
            diagnostics.last_provider_error = None;
            diagnostics.last_proactive_message = None;
            diagnostics.last_bubble_emitted_at = None;
            diagnostics.last_bubble_received_at = None;
            diagnostics.last_bubble_rendered_at = None;
            diagnostics.last_bubble_visible = None;
            diagnostics.last_bubble_suppressed_at = None;
            diagnostics.gate_status = "N/A".to_string();
            diagnostics.provider_status = "NOT_CALLED".to_string();
            diagnostics.decision_status = "N/A".to_string();
            diagnostics.bubble_status = "NOT_EMITTED".to_string();
        }
        "gate" => {
            diagnostics.last_gate_mode = update.gate_mode.clone();
            diagnostics.last_gate_allowed = update.allowed;
            diagnostics.gate_status = match update.allowed {
                Some(true) => "PASS",
                Some(false) => "BLOCKED",
                None => "N/A",
            }
            .to_string();
        }
        "blocked" => {
            diagnostics.last_result = Some("BLOCKED".to_string());
            diagnostics.last_block_reason = update.reason;
        }
        "decision" => {
            diagnostics.last_agent_decision = update.decision.clone();
            diagnostics.decision_status = match update.decision.as_deref() {
                Some("speak") => "SPEAK",
                Some("noop") => "NOOP",
                _ => "N/A",
            }
            .to_string();
            if let Some(result) = update.result {
                diagnostics.last_result = Some(result);
            }
        }
        "proactive_speak" => {
            diagnostics.last_result = Some("SPEAK".to_string());
            diagnostics.last_proactive_message = update.message;
        }
        "bubble_emitted" => {
            diagnostics.last_bubble_emitted_at = Some(now);
            diagnostics.bubble_status = "EMITTED".to_string();
        }
        "bubble_received" => {
            diagnostics.last_bubble_received_at = Some(now);
            diagnostics.bubble_status = "RECEIVED".to_string();
        }
        "bubble_rendered" => {
            diagnostics.last_bubble_rendered_at = Some(now);
            diagnostics.last_bubble_visible = update.visible;
            diagnostics.bubble_status = if update.visible == Some(true) {
                "RENDERED".to_string()
            } else {
                "SUPPRESSED".to_string()
            };
        }
        "bubble_suppressed" => {
            diagnostics.last_result = Some("SPEAK_SUPPRESSED".to_string());
            diagnostics.last_block_reason = update.reason;
            diagnostics.last_bubble_suppressed_at = Some(now);
            diagnostics.last_bubble_visible = Some(false);
            diagnostics.bubble_status = "SUPPRESSED".to_string();
        }
        "provider_error" => {
            diagnostics.last_result = Some("FAILED".to_string());
            diagnostics.last_provider_error = update.error;
            diagnostics.provider_status = "ERROR".to_string();
        }
        "runtime_error" => {
            diagnostics.last_result = Some("FAILED".to_string());
            diagnostics.last_runtime_error = update.error;
        }
        "completed" => {
            if let Some(result) = update.result {
                diagnostics.last_result = Some(result);
            }
            diagnostics.in_flight = false;
            diagnostics.in_flight_since = None;
        }
        _ => {}
    }
    let event_id = update
        .event_id
        .or_else(|| diagnostics.current_event_id.clone());
    let trace_bubble_stage = matches!(
        update.stage.as_str(),
        "bubble_emitted" | "bubble_received" | "bubble_rendered" | "bubble_suppressed"
    );
    drop(diagnostics);
    if trace_bubble_stage && let Some(event_id) = event_id {
        state
            .database
            .insert_action(&ActionTrace {
                id: Uuid::new_v4().to_string(),
                event_id,
                action_type: format!("heartbeat_{}", update.stage),
                timestamp: now,
                payload_json: Some(trace_payload),
                success: update.stage != "bubble_suppressed",
                error: if update.stage == "bubble_suppressed" {
                    suppression_reason.or_else(|| Some("visible_bubble_has_priority".to_string()))
                } else {
                    None
                },
            })
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn get_recent_proactive_speech_timestamps(
    state: State<'_, AppState>,
) -> Result<Vec<i64>, String> {
    state
        .database
        .get_recent_proactive_speech_timestamps(timestamp_ms() - MAX_COOLDOWN_MS)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_heartbeat_diagnostics(
    state: State<'_, AppState>,
) -> Result<HeartbeatDiagnostics, String> {
    let settings = state
        .database
        .get_app_settings()
        .map_err(|error| error.to_string())?;
    let recent = state
        .database
        .get_recent_proactive_speech_timestamps(timestamp_ms() - MAX_COOLDOWN_MS)
        .map_err(|error| error.to_string())?;
    let now = timestamp_ms();
    let pet_state = state
        .database
        .get_pet_state()
        .map_err(|error| error.to_string())?;
    let frequency_multiplier = match settings.proactive_frequency.as_str() {
        "low" => 1.5,
        "high" => 0.6,
        _ => 1.0,
    };
    let cooldown_ms =
        (settings.proactive_cooldown_minutes as f64 * frequency_multiplier * 60_000.0) as i64;
    let remaining = recent
        .iter()
        .max()
        .map(|last| (last + cooldown_ms - now).max(0))
        .unwrap_or(0);
    let mut diagnostics = state
        .heartbeat
        .diagnostics
        .lock()
        .map_err(|_| "Heartbeat diagnostics lock poisoned".to_string())?
        .clone();
    diagnostics.enabled = settings.agent_heartbeat;
    diagnostics.dev_mode = cfg!(debug_assertions) && settings.heartbeat_dev_mode;
    diagnostics.proactive_interaction_enabled = settings.proactive_interaction;
    diagnostics.recent_interaction_remaining_ms = pet_state
        .last_user_interaction_at
        .map(|last| (last + RECENT_USER_WINDOW_MS - now).max(0))
        .unwrap_or(0);
    diagnostics.cooldown_remaining_ms = remaining;
    diagnostics.proactive_messages_this_hour = recent
        .iter()
        .filter(|&&t| t > now - 60 * 60_000 && t <= now)
        .count();
    diagnostics.do_not_disturb = settings.do_not_disturb;
    diagnostics.quiet_hours_enabled = settings.quiet_hours_enabled;
    diagnostics.quiet_hours_start = settings.quiet_hours_start;
    diagnostics.quiet_hours_end = settings.quiet_hours_end;
    Ok(diagnostics)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_codex_transport_has_no_http_status() {
        let state = HeartbeatState::new();
        state.record_provider_response(1, None, None);
        assert_eq!(state.diagnostics.lock().unwrap().provider_status, "SUCCESS");
        state.record_provider_response(2, None, Some("disconnected".to_owned()));
        assert_eq!(state.diagnostics.lock().unwrap().provider_status, "ERROR");
    }

    #[test]
    fn scheduling_jitter_stays_within_bounds() {
        assert_eq!(next_delay_ms(1_800, 0.0, false), 1_350_000);
        assert_eq!(next_delay_ms(1_800, 0.5, false), 1_800_000);
        assert_eq!(next_delay_ms(1_800, 1.0, false), 2_250_000);
        assert_eq!(next_delay_ms(1, 0.5, false), 600_000);
    }

    #[test]
    fn seeded_scheduling_is_deterministic_and_not_fixed() {
        let first = next_delay_ms(1_800, 0.2, false);
        let again = next_delay_ms(1_800, 0.2, false);
        let second = next_delay_ms(1_800, 0.8, false);
        assert_eq!(first, again);
        assert_ne!(first, second);
    }

    #[test]
    fn accelerated_mode_always_stays_between_ten_and_thirty_seconds() {
        assert_eq!(next_delay_ms(10, 0.0, true), 10_000);
        assert_eq!(next_delay_ms(20, 0.0, true), 15_000);
        assert_eq!(next_delay_ms(20, 1.0, true), 25_000);
        assert_eq!(next_delay_ms(30, 1.0, true), 30_000);
    }

    #[test]
    fn accelerated_scheduling_does_not_force_agent_speech() {
        assert_eq!(scheduled_gate_mode(false), "production");
        assert_eq!(scheduled_gate_mode(true), "production");
    }
}
