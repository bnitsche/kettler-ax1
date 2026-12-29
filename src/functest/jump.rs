//! A set value graded by when it arrives: the jumps of "Software steuert" and the
//! values set after a rider action.

use std::time::Duration;

use super::override_step::Override;
use super::pause::Pause;
use super::recovery::Recovery;
use super::{FunctionTest, Stage, TestOutput, Timing, secs};
use crate::functest_report::Outcome;
use crate::protocol::Status;
use crate::session::Input;

/// Actual watts within this of the target count as following it.
const FOLLOW_TOLERANCE: u16 = 10;

/// One set value; times are relative to `since`.
#[derive(Clone, Copy, Debug)]
pub(super) struct Jump {
    pub(super) index: usize,
    pub(super) target: u16,
    pub(super) since: Duration,
    pub(super) arrived: Option<Duration>,
    /// The session sent the target again (without `Adjust`) before it arrived.
    pub(super) resent: bool,
    pub(super) follows: Option<Duration>,
    /// Last target the device reported in this window.
    pub(super) device: Option<u16>,
}

impl Jump {
    pub(super) fn new(index: usize, target: u16, since: Duration) -> Self {
        Jump {
            index,
            target,
            since,
            arrived: None,
            resent: false,
            follows: None,
            device: None,
        }
    }

    /// Records a status in this jump's window.
    pub(super) fn track(&mut self, status: &Status, at: Duration) {
        let into = at.saturating_sub(self.since);
        self.device = Some(status.target_watts);
        if self.arrived.is_none() && status.target_watts == self.target {
            self.arrived = Some(into);
        }
        if self.follows.is_none() && status.actual_watts.abs_diff(self.target) <= FOLLOW_TOLERANCE {
            self.follows = Some(into);
        }
    }
}

impl FunctionTest {
    /// Sets `target` through the session, as the rider's buttons in the app would.
    pub(super) fn adjust_to(&mut self, target: u16, out: &mut TestOutput) {
        let Some(s) = self.session.as_mut() else {
            return;
        };
        let delta = i32::from(target) - i32::from(s.view().target_watts);
        // Even a delta of 0 must put `target` on the wire: the device may not hold it.
        let sent = s.handle(Input::Adjust(delta as i16)).send_power;
        self.set_power(sent.unwrap_or(target), out);
    }

    /// Passed when the target arrived within `arrive`.
    pub(super) fn grade(&self, j: &Jump, arrive: Duration) -> (Outcome, String) {
        let shown = self.session.as_ref().map(|s| s.view().target_watts);
        let (outcome, mut detail) = match j.arrived {
            Some(t) if t <= arrive => {
                let late = if j.resent {
                    ", erst nach Nachsenden"
                } else {
                    ""
                };
                (Outcome::Passed, format!("nach {:.1} s{late}", secs(t)))
            }
            Some(t) => {
                let late = if j.resent { " (nach Nachsenden)" } else { "" };
                (
                    Outcome::Failed,
                    format!("kam nach {:.1} s an{late}", secs(t)),
                )
            }
            None => (
                Outcome::Failed,
                j.device
                    .map_or("kam nicht an, kein Status".to_string(), |w| {
                        format!("kam nicht an, Gerät blieb bei {w} W")
                    }),
            ),
        };
        if outcome == Outcome::Failed
            && let Some(w) = shown.filter(|&w| w != j.target)
        {
            detail.push_str(&format!(", Software übernahm {w} W"));
        }
        (outcome, detail)
    }

    /// The window that grades a set value like a jump, if one is open.
    pub(super) fn jump_mut(&mut self) -> Option<&mut Jump> {
        match &mut self.stage {
            Stage::Control(j)
            | Stage::Override(Override::Pw(j))
            | Stage::Pause(Pause::Pw { jump: j, .. })
            | Stage::Recovery(Recovery::Pw { jump: j, .. }) => Some(j),
            _ => None,
        }
    }
}

/// How long a value set after a rider action may take: at least `jump_hold`, and at
/// least the arrival limit, so a late arrival is still measured.
pub(super) fn pw_hold(t: &Timing, arrive: Duration) -> Duration {
    t.jump_hold.max(arrive)
}
