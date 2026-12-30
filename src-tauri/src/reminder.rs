use crate::scheduler;
use crate::timestamp_ms;
use std::{sync::Mutex, thread};

use tauri::{AppHandle, Manager, State};

use crate::{database::Database, window};

const BUBBLE_BUSY_RETRY_MS: u64 = 1_000;
const CLAIM_LEASE_MS: i64 = 30_000;

pub struct ReminderState {
    pub wake: scheduler::Wake,
    ui_registration: Mutex<Option<String>>,
}

impl ReminderState {
    pub fn new() -> Self {
        Self {
            ui_registration: Mutex::new(None),
            wake: scheduler::Wake::default(),
        }
    }

    fn is_ui_ready(&self) -> bool {
        self.ui_registration
            .lock()
            .is_ok_and(|registration| registration.is_some())
    }

    fn set_ui_ready(&self, registration_id: String, ready: bool) -> Result<(), String> {
        if registration_id.trim().is_empty() {
            return Err("Reminder UI registration id cannot be empty".to_string());
        }
        let mut current = self
            .ui_registration
            .lock()
            .map_err(|_| "Reminder UI readiness lock poisoned".to_string())?;
        if ready {
            *current = Some(registration_id);
            self.wake.notify();
        } else if current.as_deref() == Some(registration_id.as_str()) {
            *current = None;
        }
        Ok(())
    }
}

#[cfg_attr(not(test), tauri::command)]
pub fn set_reminder_ui_ready(
    state: State<'_, ReminderState>,
    registration_id: String,
    ready: bool,
) -> Result<(), String> {
    state.set_ui_ready(registration_id, ready)
}

fn reminder_duration_ms(title: &str) -> u64 {
    let characters = title.trim().chars().count() as u64;
    (3_200 + characters.saturating_mul(85)).clamp(5_000, 20_000)
}

#[derive(Debug, PartialEq)]
enum DispatchOutcome {
    UiNotReady,
    Idle,
    Deferred,
    Delivered,
}

fn dispatch_due_once_if_ready(
    database: &Database,
    reminder_state: &ReminderState,
    now: i64,
    show: impl FnOnce(&str, u64) -> Result<bool, String>,
) -> Result<DispatchOutcome, String> {
    if !reminder_state.is_ui_ready() {
        return Ok(DispatchOutcome::UiNotReady);
    }
    dispatch_due_once(database, now, |title, duration_ms| {
        // Reload/unmount can begin between the first readiness check and the DB lease. In that
        // case, return a normal deferral so the exact lease is released instead of emitting into
        // a page whose listener is going away.
        if !reminder_state.is_ui_ready() {
            return Ok(false);
        }
        show(title, duration_ms)
    })
}

fn dispatch_due_once(
    database: &Database,
    now: i64,
    show: impl FnOnce(&str, u64) -> Result<bool, String>,
) -> Result<DispatchOutcome, String> {
    let Some(reminder) = database
        .claim_next_due_reminder(now, now.saturating_sub(CLAIM_LEASE_MS))
        .map_err(|error| error.to_string())?
    else {
        return Ok(DispatchOutcome::Idle);
    };
    let delivery_token = reminder
        .delivery_claimed_at
        .ok_or_else(|| "Claimed reminder is missing its delivery token".to_string())?;

    match show(&reminder.title, reminder_duration_ms(&reminder.title)) {
        Ok(true) => {
            if database
                .finish_reminder_delivery(&reminder.id, delivery_token, timestamp_ms())
                .map_err(|error| error.to_string())?
            {
                Ok(DispatchOutcome::Delivered)
            } else {
                Err("Reminder delivery lease was lost before completion".to_string())
            }
        }
        Ok(false) => {
            database
                .release_reminder_delivery(&reminder.id, delivery_token)
                .map_err(|error| error.to_string())?;
            Ok(DispatchOutcome::Deferred)
        }
        Err(error) => {
            database
                .release_reminder_delivery(&reminder.id, delivery_token)
                .map_err(|release_error| {
                    format!("{error}; failed to release reminder lease: {release_error}")
                })?;
            Err(error)
        }
    }
}

pub fn start_scheduler(app: AppHandle) {
    let changes = app.state::<ReminderState>().wake.subscribe();
    thread::spawn(move || {
        loop {
            let now = timestamp_ms();
            let outcome = {
                let database = &app.state::<crate::state::AppState>().database;
                let reminder_state = app.state::<ReminderState>();
                dispatch_due_once_if_ready(database, &reminder_state, now, |title, duration_ms| {
                    window::open_reminder_bubble(app.clone(), format!("⏰ {title}"), duration_ms)
                        .map(|placement| placement.is_some())
                })
            };
            let delay = match outcome {
                Ok(DispatchOutcome::Deferred) => BUBBLE_BUSY_RETRY_MS,
                Ok(DispatchOutcome::UiNotReady) => scheduler::wait_ms(now, None),
                Ok(DispatchOutcome::Delivered) => 250,
                Ok(DispatchOutcome::Idle) => match app
                    .state::<crate::state::AppState>()
                    .database
                    .next_reminder_at(CLAIM_LEASE_MS)
                {
                    Ok(deadline) => scheduler::wait_ms(timestamp_ms(), deadline),
                    Err(_) => BUBBLE_BUSY_RETRY_MS,
                },
                Err(error) => {
                    eprintln!("Reminder scheduler delivery failed: {error}");
                    BUBBLE_BUSY_RETRY_MS
                }
            };
            scheduler::wait(&changes, delay);
        }
    });
}

#[cfg(test)]
mod evaluation;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overdue_reminder_is_delivered_once_without_a_provider() {
        let database = Database::in_memory().unwrap();
        let reminder = database
            .create_task_item("reminder", "喝水", Some(1_000))
            .unwrap();
        let mut displayed = Vec::new();

        assert_eq!(
            dispatch_due_once(&database, 2_000, |title, _| {
                displayed.push(title.to_string());
                Ok(true)
            })
            .unwrap(),
            DispatchOutcome::Delivered
        );
        assert_eq!(
            dispatch_due_once(&database, 3_000, |_, _| panic!("must not repeat")).unwrap(),
            DispatchOutcome::Idle
        );
        assert_eq!(displayed, ["喝水"]);
        let stored = database
            .list_task_items(Some("reminder"), true)
            .unwrap()
            .into_iter()
            .find(|item| item.id == reminder.id)
            .unwrap();
        assert_eq!(stored.status, "done");
        assert!(stored.delivered_at.is_some());
        assert!(stored.delivery_claimed_at.is_none());
    }

    #[test]
    fn startup_overdue_is_not_claimed_until_the_ui_listener_is_ready() {
        let database = Database::in_memory().unwrap();
        let state = ReminderState::new();
        let reminder = database
            .create_task_item("reminder", "启动后补发", Some(1_000))
            .unwrap();

        assert_eq!(
            dispatch_due_once_if_ready(&database, &state, 2_000, |_, _| {
                panic!("UI must not be called before its listener is ready")
            })
            .unwrap(),
            DispatchOutcome::UiNotReady
        );
        let untouched = database
            .list_task_items(Some("reminder"), false)
            .unwrap()
            .into_iter()
            .find(|item| item.id == reminder.id)
            .unwrap();
        assert!(untouched.delivery_claimed_at.is_none());

        *state.ui_registration.lock().unwrap() = Some("test-ui".to_string());
        assert_eq!(
            dispatch_due_once_if_ready(&database, &state, 2_001, |title, _| {
                assert_eq!(title, "启动后补发");
                Ok(true)
            })
            .unwrap(),
            DispatchOutcome::Delivered
        );
    }

    #[test]
    fn stale_ui_cleanup_cannot_disable_a_new_reload_registration() {
        let state = ReminderState::new();
        state.set_ui_ready("old-page".to_string(), true).unwrap();
        state.set_ui_ready("new-page".to_string(), true).unwrap();
        state.set_ui_ready("old-page".to_string(), false).unwrap();
        assert!(state.is_ui_ready());
        state.set_ui_ready("new-page".to_string(), false).unwrap();
        assert!(!state.is_ui_ready());
    }

    #[test]
    fn busy_or_failed_bubble_releases_the_exact_claim_for_retry() {
        let database = Database::in_memory().unwrap();
        let reminder = database
            .create_task_item("reminder", "开会", Some(1_000))
            .unwrap();

        assert_eq!(
            dispatch_due_once(&database, 2_000, |_, _| Ok(false)).unwrap(),
            DispatchOutcome::Deferred
        );
        let pending = database.list_task_items(Some("reminder"), false).unwrap();
        assert_eq!(pending[0].id, reminder.id);
        assert!(pending[0].delivery_claimed_at.is_none());

        assert_eq!(
            dispatch_due_once(&database, 2_500, |_, _| {
                Err("bubble window unavailable".to_string())
            })
            .unwrap_err(),
            "bubble window unavailable"
        );
        let pending_after_error = database.list_task_items(Some("reminder"), false).unwrap();
        assert!(pending_after_error[0].delivery_claimed_at.is_none());

        assert_eq!(
            dispatch_due_once(&database, 3_000, |_, _| Ok(true)).unwrap(),
            DispatchOutcome::Delivered
        );
        assert!(
            database
                .list_task_items(Some("reminder"), false)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn stale_claim_can_be_recovered_but_wrong_token_cannot_finalize_it() {
        let database = Database::in_memory().unwrap();
        let reminder = database
            .create_task_item("reminder", "提交报告", Some(1_000))
            .unwrap();
        let first = database.claim_next_due_reminder(2_000, 0).unwrap().unwrap();
        let first_token = first.delivery_claimed_at.unwrap();
        let second = database
            .claim_next_due_reminder(40_000, 10_000)
            .unwrap()
            .unwrap();
        let second_token = second.delivery_claimed_at.unwrap();
        assert_ne!(first_token, second_token);
        assert!(
            !database
                .finish_reminder_delivery(&reminder.id, first_token, 40_001)
                .unwrap()
        );
        assert!(
            database
                .finish_reminder_delivery(&reminder.id, second_token, 40_002)
                .unwrap()
        );
    }
}
