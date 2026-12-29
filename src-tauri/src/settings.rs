use serde::{Deserialize, Serialize};
use tauri::State;

use crate::trace::ActionTraceSummary;
use crate::{pet_state::PetState, state::AppState};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub pet_name: String,
    pub pet_size: String,
    pub auto_wander: bool,
    pub wander_interval_seconds: i64,
    pub movement_speed: String,
    pub proactive_interaction: bool,
    pub proactive_frequency: String,
    pub agent_heartbeat: bool,
    pub agent_heartbeat_interval_seconds: i64,
    #[serde(default)]
    pub heartbeat_dev_mode: bool,
    pub proactive_cooldown_minutes: i64,
    pub max_proactive_messages_per_hour: i64,
    pub do_not_disturb: bool,
    pub quiet_hours_enabled: bool,
    pub quiet_hours_start: String,
    pub quiet_hours_end: String,
}

impl AppSettings {
    pub(crate) fn validate(&mut self) -> Result<(), String> {
        self.pet_name = self.pet_name.trim().chars().take(60).collect();
        if self.pet_name.is_empty() {
            return Err("Pet name is required".to_string());
        }
        if !matches!(self.pet_size.as_str(), "small" | "medium" | "large") {
            return Err("Pet size must be small, medium, or large".to_string());
        }
        self.wander_interval_seconds = self.wander_interval_seconds.clamp(20, 120);
        if !matches!(self.movement_speed.as_str(), "slow" | "normal" | "fast") {
            return Err("Movement speed must be slow, normal, or fast".to_string());
        }
        self.agent_heartbeat_interval_seconds = if cfg!(debug_assertions) && self.heartbeat_dev_mode
        {
            self.agent_heartbeat_interval_seconds.clamp(10, 30)
        } else {
            self.agent_heartbeat_interval_seconds.clamp(600, 7_200)
        };
        if !cfg!(debug_assertions) {
            self.heartbeat_dev_mode = false;
        }
        self.proactive_cooldown_minutes = self.proactive_cooldown_minutes.clamp(5, 240);
        self.max_proactive_messages_per_hour = self.max_proactive_messages_per_hour.clamp(0, 10);
        if !matches!(self.proactive_frequency.as_str(), "low" | "normal" | "high") {
            return Err("Proactive frequency must be low, normal, or high".to_string());
        }
        if !valid_time(&self.quiet_hours_start) || !valid_time(&self.quiet_hours_end) {
            return Err("Quiet hours must use HH:MM format".to_string());
        }
        Ok(())
    }
}

fn valid_time(value: &str) -> bool {
    let Some((hours, minutes)) = value.split_once(':') else {
        return false;
    };
    matches!(
        (hours.parse::<u8>(), minutes.parse::<u8>()),
        (Ok(hours), Ok(minutes)) if hours < 24 && minutes < 60
    )
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeOverview {
    pub pet_state: PetState,
    pub memory_count: i64,
    pub semantic_count: i64,
    pub episodic_count: i64,
    pub relationship_count: i64,
    pub trace_count: i64,
    pub last_proactive_action: Option<ActionTraceSummary>,
    pub recent_skill_calls: Vec<ActionTraceSummary>,
    pub recent_failures: Vec<ActionTraceSummary>,
}

#[tauri::command]
pub fn get_app_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state
        .database
        .get_app_settings()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn update_app_settings(
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    settings.validate()?;
    state
        .database
        .save_app_settings(&settings)
        .map_err(|error| error.to_string())?;
    state.heartbeat.wake.notify();
    Ok(settings)
}

#[tauri::command]
pub fn get_runtime_overview(state: State<'_, AppState>) -> Result<RuntimeOverview, String> {
    let pet_state = state
        .database
        .get_pet_state()
        .map_err(|error| error.to_string())?;
    let (memory_count, semantic_count, episodic_count, relationship_count, trace_count) = state
        .database
        .runtime_counts()
        .map_err(|error| error.to_string())?;
    Ok(RuntimeOverview {
        pet_state,
        memory_count,
        semantic_count,
        episodic_count,
        relationship_count,
        trace_count,
        last_proactive_action: state
            .database
            .get_last_heartbeat_action()
            .map_err(|error| error.to_string())?,
        recent_skill_calls: state
            .database
            .get_recent_skill_calls(10)
            .map_err(|error| error.to_string())?,
        recent_failures: state
            .database
            .get_recent_failures(10)
            .map_err(|error| error.to_string())?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use uuid::Uuid;

    #[test]
    fn clamps_simple_behavior_ranges() {
        let mut settings = AppSettings {
            pet_name: " Miku ".to_string(),
            pet_size: "large".to_string(),
            auto_wander: true,
            wander_interval_seconds: 500,
            movement_speed: "fast".to_string(),
            proactive_interaction: false,
            proactive_frequency: "normal".to_string(),
            agent_heartbeat: false,
            agent_heartbeat_interval_seconds: 60,
            heartbeat_dev_mode: false,
            proactive_cooldown_minutes: 30,
            max_proactive_messages_per_hour: 2,
            do_not_disturb: false,
            quiet_hours_enabled: false,
            quiet_hours_start: "23:00".to_string(),
            quiet_hours_end: "08:00".to_string(),
        };
        settings.validate().unwrap();
        assert_eq!(settings.pet_name, "Miku");
        assert_eq!(settings.wander_interval_seconds, 120);
    }

    #[test]
    fn heartbeat_settings_survive_database_reopen() {
        let path = std::env::temp_dir().join(format!("remi-settings-{}.sqlite3", Uuid::new_v4()));
        {
            let database = Database::open(&path).unwrap();
            let mut settings = database.get_app_settings().unwrap();
            settings.agent_heartbeat = true;
            settings.agent_heartbeat_interval_seconds = 1_800;
            settings.proactive_interaction = true;
            database.save_app_settings(&settings).unwrap();
        }
        {
            let database = Database::open(&path).unwrap();
            let settings = database.get_app_settings().unwrap();
            assert!(settings.agent_heartbeat);
            assert!(settings.proactive_interaction);
            assert_eq!(settings.agent_heartbeat_interval_seconds, 1_800);
        }
        let _ = std::fs::remove_file(path);
    }
}
