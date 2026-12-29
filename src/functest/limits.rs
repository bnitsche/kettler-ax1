//! Step 3, "Grenzen": raw values past the session, only measured.

use std::time::Duration;

use super::{FunctionTest, LIMITS_TITLE, Stage, StepId, TestOutput, closes, over};
use crate::functest_report::Outcome;
use crate::protocol::Status;
use crate::session::Input;

/// Raw values of "Grenzen", sent past the session (its clamp would stop 20 and 450+ W).
pub(super) const LIMITS: [u16; 7] = [20, 25, 27, 33, 400, 600, 650];
/// Sent after the limits, so the session's target holds again.
const AFTER_LIMITS: u16 = 100;
/// How often the restore is re-sent while the device still reports another target.
const MAX_RESENDS: u8 = 4;

const SAY_LIMITS_WARN: &str = "Gleich kommen kurz bis zu 650 Watt. Weitertreten.";
const SAY_LIMITS: &str = "Weitertreten. Die Software prüft die Grenzen.";

#[derive(Clone, Copy, Debug)]
pub(super) enum Limits {
    Warn {
        since: Duration,
    },
    Value {
        index: usize,
        since: Duration,
        device: Option<u16>,
    },
    /// `AFTER_LIMITS` sent; waits for it to arrive, at most `limit_hold`, and sends it
    /// again (at most `MAX_RESENDS` times) on a status that still shows another target.
    Restore {
        since: Duration,
        resends: u8,
    },
}

impl FunctionTest {
    pub(super) fn enter_limits(&mut self, at: Duration, out: &mut TestOutput) {
        self.stage = Stage::Limits(Limits::Warn { since: at });
        out.marks.push(format!("Schritt 3: {LIMITS_TITLE}"));
        self.instruct(SAY_LIMITS_WARN, out);
    }

    fn start_limit(&mut self, index: usize, at: Duration, out: &mut TestOutput) {
        self.stage = Stage::Limits(Limits::Value {
            index,
            since: at,
            device: None,
        });
        self.set_power(LIMITS[index], out);
    }

    pub(super) fn limits_status(
        &mut self,
        mut limits: Limits,
        status: Status,
        at: Duration,
        out: &mut TestOutput,
    ) {
        // The session must neither take the raw values as an override nor pause, so it
        // sees its own target.
        if let Some(own) = self.session.as_ref().map(|s| s.view().target_watts) {
            let shown = Status {
                target_watts: own,
                ..status
            };
            self.forward(Input::Status { status: shown, at }, out);
        }
        match &mut limits {
            Limits::Value { device, .. } => *device = Some(status.target_watts),
            Limits::Restore { .. } if status.target_watts == AFTER_LIMITS => {
                return self.next_step(StepId::Limits, at, out);
            }
            Limits::Restore { resends, .. } if *resends < MAX_RESENDS => {
                *resends += 1;
                self.set_power(AFTER_LIMITS, out);
            }
            _ => {}
        }
        self.stage = Stage::Limits(limits);
    }

    pub(super) fn limits_time(&mut self, limits: Limits, at: Duration, out: &mut TestOutput) {
        let hold = self.timing.limit_hold;
        match limits {
            Limits::Warn { since } if over(at, since, hold) => {
                self.instruct(SAY_LIMITS, out);
                self.start_limit(0, at, out);
            }
            Limits::Value {
                index,
                since,
                device,
            } if closes(at, since, hold, device.is_some()) => {
                let detail =
                    device.map_or("kein Status".to_string(), |w| format!("Gerät meldet {w} W"));
                self.check(
                    LIMITS_TITLE,
                    &format!("PW {}", LIMITS[index]),
                    Outcome::Measured,
                    detail,
                );
                if index + 1 < LIMITS.len() {
                    self.start_limit(index + 1, at, out);
                } else {
                    self.stage = Stage::Limits(Limits::Restore {
                        since: at,
                        resends: 0,
                    });
                    self.set_power(AFTER_LIMITS, out);
                }
            }
            Limits::Restore { since, .. } if over(at, since, hold) => {
                self.next_step(StepId::Limits, at, out);
            }
            _ => {}
        }
    }
}
