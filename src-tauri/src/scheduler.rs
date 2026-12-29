//! A single pending signal covers any number of changes while the worker is busy.
use std::{
    sync::{
        OnceLock,
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    time::Duration,
};

#[derive(Default)]
pub struct Wake(OnceLock<SyncSender<()>>);

impl Wake {
    pub fn subscribe(&self) -> Receiver<()> {
        let (tx, rx) = sync_channel(1);
        self.0.set(tx).expect("scheduler already running");
        rx
    }

    pub fn notify(&self) {
        if let Some(tx) = self.0.get() {
            let _ = tx.try_send(());
        }
    }
}

/// Recheck wall-clock time periodically to handle computer sleep or a changed clock.
pub fn wait_ms(now: i64, deadline: Option<i64>) -> u64 {
    deadline.map_or(30_000, |due| {
        due.saturating_sub(now).clamp(1, 30_000) as u64
    })
}

pub fn wait(changes: &Receiver<()>, delay: u64) {
    let _ = changes.recv_timeout(Duration::from_millis(delay));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn changes_are_coalesced_even_before_the_worker_waits() {
        let wake = Wake::default();
        let rx = wake.subscribe();
        wake.notify();
        wake.notify();
        assert_eq!(rx.try_recv(), Ok(()));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn tracks_short_deadlines_without_polling_while_idle() {
        assert_eq!(wait_ms(1000, None), 30_000);
        assert_eq!(wait_ms(1000, Some(1130)), 130);
        assert_eq!(wait_ms(1000, Some(91000)), 30_000);
        assert_eq!(wait_ms(1000, Some(990)), 1);
    }
}
