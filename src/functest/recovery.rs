//! Extra checks, part two: the cockpit's recovery button, and `PW` after it.

use std::time::Duration;

use super::jump::{Jump, pw_hold};
use super::{ABORTED, EXTRAS, FunctionTest, Stage, StepId, TestOutput, closes, over};
use crate::functest_report::Outcome;
use crate::protocol::Status;
use crate::session::Input;

/// Set at the first status with rpm above 0 after the measurement.
const AFTER_RECOVERY: u16 = 100;

const SAY_RECOVERY: &str = "Drücke die Recovery-Taste und tritt dabei weiter.";

const MEASUREMENT: &str = "Recovery-Messung";
const PW_AFTER_RECOVERY: &str = "PW nach Recovery";
const NOT_PRESSED: &str = "Recovery-Taste nicht gedrückt";

#[derive(Clone, Copy, Debug)]
pub(super) enum Recovery {
    /// Waits for a status with `recovery`, at most `recovery_window`.
    Wait { since: Duration, log: RecoveryLog },
    /// The cockpit measures; waits for its end, at most `recovery_window`.
    Running { since: Duration, log: RecoveryLog },
    /// The measurement ended; waits for a status with rpm above 0, at most
    /// `resume_window`.
    After { since: Duration, log: RecoveryLog },
    /// `AFTER_RECOVERY` set, graded like a jump.
    Pw { jump: Jump, log: RecoveryLog },
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct RecoveryLog {
    /// Pulse field of the last recovery status at `00;00`.
    result: Option<u16>,
    /// A `CM` was sent during this step.
    pub(super) cm: bool,
}

impl FunctionTest {
    pub(super) fn enter_recovery(&mut self, at: Duration, out: &mut TestOutput) {
        self.stage = Stage::Recovery(Recovery::Wait {
            since: at,
            log: RecoveryLog::default(),
        });
        self.instruct(SAY_RECOVERY, out);
    }

    /// The session gets every status first: it pauses itself during the measurement
    /// and is active again at the first status with rpm above 0.
    pub(super) fn recovery_status(&mut self, status: Status, at: Duration, out: &mut TestOutput) {
        self.forward(Input::Status { status, at }, out);
        let Stage::Recovery(r) = self.stage else {
            return;
        };
        match r {
            Recovery::Wait { mut log, .. } if status.recovery => {
                log.record(&status);
                self.stage = Stage::Recovery(Recovery::Running { since: at, log });
            }
            Recovery::Wait { .. } => {}
            Recovery::Running { since, mut log } if status.recovery => {
                log.record(&status);
                self.stage = Stage::Recovery(Recovery::Running { since, log });
            }
            Recovery::Running { log, .. } => {
                self.measured(&log);
                self.stage = Stage::Recovery(Recovery::After { since: at, log });
                if status.rpm > 0 {
                    self.start_recovery_pw(log, at, out);
                }
            }
            Recovery::After { log, .. } if status.rpm > 0 => {
                self.start_recovery_pw(log, at, out);
            }
            Recovery::After { .. } => {}
            Recovery::Pw { mut jump, log } => {
                jump.track(&status, at);
                if jump.arrived.is_some() {
                    return self.close_recovery_pw(jump, log, at, out);
                }
                self.stage = Stage::Recovery(Recovery::Pw { jump, log });
            }
        }
    }

    pub(super) fn recovery_time(&mut self, r: Recovery, at: Duration, out: &mut TestOutput) {
        let t = &self.timing;
        match r {
            Recovery::Wait { since, .. } if over(at, since, t.recovery_window) => {
                for label in [MEASUREMENT, PW_AFTER_RECOVERY] {
                    self.check(EXTRAS, label, Outcome::NotChecked, NOT_PRESSED.to_string());
                }
                self.next_step(StepId::Recovery, at, out);
            }
            Recovery::Running { since, log } if over(at, since, t.recovery_window) => {
                self.measured(&log);
                self.check(
                    EXTRAS,
                    PW_AFTER_RECOVERY,
                    Outcome::NotChecked,
                    "Recovery endete nicht".to_string(),
                );
                self.next_step(StepId::Recovery, at, out);
            }
            Recovery::After { since, .. } if over(at, since, t.resume_window) => {
                self.check(
                    EXTRAS,
                    PW_AFTER_RECOVERY,
                    Outcome::NotChecked,
                    "kein Status mit Trittfrequenz nach der Recovery".to_string(),
                );
                self.next_step(StepId::Recovery, at, out);
            }
            Recovery::Pw { jump, log }
                if closes(
                    at,
                    jump.since,
                    pw_hold(t, t.arrive_after_pause),
                    jump.device.is_some(),
                ) =>
            {
                self.close_recovery_pw(jump, log, at, out);
            }
            _ => {}
        }
    }

    fn start_recovery_pw(&mut self, log: RecoveryLog, at: Duration, out: &mut TestOutput) {
        self.stage = Stage::Recovery(Recovery::Pw {
            jump: Jump::new(0, AFTER_RECOVERY, at),
            log,
        });
        self.adjust_to(AFTER_RECOVERY, out);
    }

    fn measured(&mut self, log: &RecoveryLog) {
        let detail = log
            .result
            .map_or("kein Ergebnis".to_string(), |p| format!("Ergebnis {p}"));
        self.check(EXTRAS, MEASUREMENT, Outcome::Measured, detail);
    }

    fn close_recovery_pw(
        &mut self,
        jump: Jump,
        log: RecoveryLog,
        at: Duration,
        out: &mut TestOutput,
    ) {
        let (outcome, mut detail) = self.grade(&jump, self.timing.arrive_after_pause);
        detail.push_str(if log.cm {
            ", nach neuem CM"
        } else {
            ", ohne neues CM"
        });
        self.check(EXTRAS, PW_AFTER_RECOVERY, outcome, detail);
        self.next_step(StepId::Recovery, at, out);
    }

    pub(super) fn recovery_log(&mut self) -> Option<&mut RecoveryLog> {
        match &mut self.stage {
            Stage::Recovery(
                Recovery::Wait { log, .. }
                | Recovery::Running { log, .. }
                | Recovery::After { log, .. }
                | Recovery::Pw { log, .. },
            ) => Some(log),
            _ => None,
        }
    }

    /// The measurement while it waits or runs, else `PW` after it.
    pub(super) fn abort_recovery(&mut self, r: Recovery) {
        let label = match r {
            Recovery::Wait { .. } | Recovery::Running { .. } => MEASUREMENT,
            Recovery::After { .. } | Recovery::Pw { .. } => PW_AFTER_RECOVERY,
        };
        self.check(EXTRAS, label, Outcome::NotChecked, ABORTED.to_string());
    }
}

impl RecoveryLog {
    fn record(&mut self, status: &Status) {
        if status.elapsed_secs == 0 {
            self.result = Some(status.pulse);
        }
    }
}
