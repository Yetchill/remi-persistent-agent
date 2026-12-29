pub mod database;
mod heartbeat;
mod items;
pub mod memory;
mod pet_pack;
mod pet_state;
mod platform;
mod profile;
mod provider;
mod reminder;
mod scheduler;
mod settings;
mod soul;
mod state;
mod trace;
mod window;
mod working_memory;

use provider::{codex, credential, model_list};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_data_dir)?;
            let database = database::Database::open(app_data_dir.join("remi.sqlite3"))?;
            let soul_path = app_data_dir.join("SOUL.md");
            soul::ensure_soul_exists(&soul_path)?;
            let credentials =
                credential::CredentialStore::persistent(app_data_dir.join("credentials"))?;
            app.manage(reminder::ReminderState::new());
            app.manage(codex::Login::default());
            app.manage(state::AppState::new(database, soul_path, credentials));
            heartbeat::start_scheduler(app.handle().clone());
            reminder::start_scheduler(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window::get_work_area,
            window::get_pet_position,
            window::set_pet_position,
            window::set_pet_window_size,
            window::open_chat_bubble,
            window::is_chat_bubble_visible,
            window::open_speech_bubble,
            window::hide_current_window,
            window::sync_chat_bubble_position,
            window::open_settings_window,
            window::quit_app,
            pet_state::get_pet_state,
            pet_state::update_pet_state,
            pet_pack::list_pet_packs,
            pet_pack::import_pet_pack,
            pet_pack::read_pet_pack_frame,
            pet_pack::activate_pet_pack,
            settings::get_app_settings,
            settings::update_app_settings,
            settings::get_runtime_overview,
            heartbeat::get_heartbeat_diagnostics,
            heartbeat::get_recent_proactive_speech_timestamps,
            heartbeat::report_heartbeat_stage,
            reminder::set_reminder_ui_ready,
            items::create_note,
            items::search_notes,
            items::update_note,
            items::delete_note,
            items::create_task_item,
            items::list_task_items,
            items::set_task_item_status,
            items::delete_task_item,
            soul::get_soul,
            soul::update_soul,
            model_list::list_provider_models,
            codex::codex_models,
            codex::cancel_codex_login,
            provider::get_provider_catalog,
            provider::save_provider,
            provider::set_provider_credential,
            provider::replace_provider_credential,
            provider::remove_provider_credential,
            provider::delete_provider,
            provider::set_active_model,
            provider::completion::complete_llm,
            profile::export_companion_profile,
            profile::preview_companion_profile,
            profile::import_companion_profile,
            trace::trace_event,
            trace::trace_action,
            trace::request_log,
            trace::request_detail,
            trace::set_log_bodies,
            trace::clear_request_log,
            memory::write_memory,
            memory::retrieve_memories,
            memory::get_relationship_summary,
            memory::get_memory_viewer,
            memory::get_memory_detail,
            memory::consolidate_memories,
            memory::archive_memory,
            memory::edit_memory,
            memory::restore_memory,
            memory::delete_memory,
            memory::pin_memory,
            working_memory::persist_message,
            working_memory::get_recent_messages,
            working_memory::clear_current_conversation,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Remi");
}

fn timestamp_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
