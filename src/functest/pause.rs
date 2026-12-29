//! Step 5, "Tretpause": the rider stops and pedals again; `PW` after the pause.

use std::time::Duration;

use super::jump::{Jump, pw_hold};
use super::{ABORTED, FunctionTest, PAUSE, Stage, StepId, TestOutput, closes, over};
use crate::functest_report::Outcome;
use crate::protocol::Status;
use crate::session::Input;

/// Set when the rider pedals again.
const AFTER_PAUSE: u16 = 90;
/// The rider counts as stopped when rpm fell this far below the rpm at the instruction
/// (a flywheel may coast and never report 0).
const STOP_DROP: u16 = 15;
/// The rider counts as pedalling again when rpm rose this far above the lowest rpm.
const RESUME_RISE: u16 = 10;

const SAY_STOP: &str = "Hör auf zu treten.";
const SAY_RESUME: &str = "Tritt wieder.";

const ANSWERS: &str = "Antwortet in der Pause";
const TARGETS: &str = "Soll in der Pause";
const RPM: &str = "U/min in der Pause";
const LINK: &str = "Verbindung";
const PW_AFTER_PAUSE: &str = "PW nach Pause";

const KEPT_PEDALLING: &str = "U/min fielen nicht";
const SILENT: &str = "kein Status vom Gerät";

#[derive(Clone, Copy, Debug)]
pub(super) enum Pause {
    /// Waits for a status with rpm 0, rpm fallen by `STOP_DROP` below `reference` (the
    /// rpm of the first status) or a lost link, at most `stop_wait`; `seen`: a status
    /// came.
    Stop {
        since: Duration,
        seen: bool,
        reference: Option<u16>,
    },
    /// The rider has stopped; measures for `pause_hold`.
    Hold { since: Duration, log: PauseLog },
    /// Waits for rpm rising again, at most `resume_window`.
    Resume { since: Duration, log: PauseLog },
    /// `AFTER_PAUSE` set at the first status with rpm above 0, graded like a jump.
    Pw { jump: Jump, log: PauseLog },
}

/// What the device did from the stop until the end of the step.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct PauseLog {
    /// Statuses during the pause (from the stop to the end of `pause_hold`).
    statuses: u32,
    /// The rpm rose again during `pause_hold`.
    pedalled: bool,
    /// rpm at the instruction to stop.
    rpm_start: Option<u16>,
    /// rpm of the latest status in `pause_hold`.
    rpm_last: Option<u16>,
    /// Lowest rpm seen from the stop on (also while waiting to resume).
    rpm_low: Option<u16>,
    /// A status in `pause_hold` showed rpm 0.
    rpm_zero: bool,
    disconnected: bool,
    /// `Connected` after the link dropped.
    reconnected: bool,
    /// A `CM` was sent.
    pub(super) cm: bool,
    /// Lowest and highest device target during the pause.
    targets: Option<(u16, u16)>,
}

impl PauseLog {
    /// rpm rose above the lowest one seen: by `RESUME_RISE`, or at all after a 0.
    fn rising(&self, rpm: u16) -> bool {
        match self.rpm_low {
            None | Some(0) => rpm > 0,
            Some(low) => rpm >= low + RESUME_RISE,
        }
    }

    fn track_low(&mut self, rpm: u16) {
        self.rpm_low = Some(self.rpm_low.map_or(rpm, |low| low.min(rpm)));
    }

    /// A status of the hold.
    fn status(&mut self, status: &Status) {
        self.statuses += 1;
        self.rpm_last = Some(status.rpm);
        self.rpm_zero |= status.rpm == 0;
        self.track_low(status.rpm);
        let w = status.target_watts;
        self.targets = Some(
            self.targets
                .map_or((w, w), |(lo, hi)| (lo.min(w), hi.max(w))),
        );
    }
}

impl FunctionTest {
    pub(super) fn enter_pause(&mut self, at: Duration, out: &mut TestOutput) {
        self.stage = Stage::Pause(Pause::Stop {
            since: at,
            seen: false,
            reference: None,
        });
        out.marks.push(format!("Schritt 5: {PAUSE}"));
        self.instruct(SAY_STOP, out);
    }

    /// The session gets the status first: at the first status with rpm above 0 it is
    /// active again before `AFTER_PAUSE` is set.
    pub(super) fn pause_status(&mut self, status: Status, at: Duration, out: &mut TestOutput) {
        self.forward(Input::Status { status, at }, out);
        let Stage::Pause(p) = &mut self.stage else {
            return;
        };
        match p {
            Pause::Stop {
                seen, reference, ..
            } => {
                *seen = true;
                let start = *reference.get_or_insert(status.rpm);
                if status.rpm == 0 || status.rpm + STOP_DROP <= start {
                    let mut log = PauseLog {
                        rpm_start: Some(start),
                        ..PauseLog::default()
                    };
                    log.status(&status);
                    *p = Pause::Hold { since: at, log };
                }
            }
            Pause::Hold { log, .. } => {
                let rose = log.rising(status.rpm);
                log.status(&status);
                if rose && !log.pedalled {
                    log.pedalled = true;
                    out.marks
                        .push("Schritt 5: in der Pause wurde getreten".to_string());
                }
            }
            Pause::Resume { log, .. } if log.rising(status.rpm) => {
                let log = *log;
                self.stage = Stage::Pause(Pause::Pw {
                    jump: Jump::new(0, AFTER_PAUSE, at),
                    log,
                });
                self.adjust_to(AFTER_PAUSE, out);
            }
            Pause::Resume { log, .. } => log.track_low(status.rpm),
            Pause::Pw { jump, log } => {
                jump.track(&status, at);
                if jump.arrived.is_some() {
                    let (jump, log) = (*jump, *log);
                    self.close_pause(log, Some(jump), at, out);
                }
            }
        }
    }

    pub(super) fn pause_time(&mut self, p: Pause, at: Duration, out: &mut TestOutput) {
        let t = &self.timing;
        match p {
            Pause::Stop { since, seen, .. } if closes(at, since, t.stop_wait, seen) => {
                // No status at all means the device fell silent without losing the link.
                let why = if seen { KEPT_PEDALLING } else { SILENT };
                for label in [ANSWERS, RPM, TARGETS, LINK, PW_AFTER_PAUSE] {
                    self.check(PAUSE, label, Outcome::NotChecked, why.to_string());
                }
                self.next_step(StepId::Pause, at, out);
            }
            Pause::Hold { since, log } if over(at, since, t.pause_hold) => {
                self.stage = Stage::Pause(Pause::Resume { since: at, log });
                self.instruct(SAY_RESUME, out);
            }
            Pause::Resume { since, log } if over(at, since, t.resume_window) => {
                self.close_pause(log, None, at, out);
            }
            Pause::Pw { jump, log }
                if closes(
                    at,
                    jump.since,
                    pw_hold(t, t.arrive_after_pause),
                    jump.device.is_some(),
                ) =>
            {
                self.close_pause(log, Some(jump), at, out);
            }
            _ => {}
        }
    }

    /// Link events of the pause: a lost link counts as the rider having stopped.
    pub(super) fn on_link(&mut self, up: bool, at: Duration) {
        if !up && matches!(self.stage, Stage::Pause(Pause::Stop { .. })) {
            let log = PauseLog {
                disconnected: true,
                ..PauseLog::default()
            };
            self.stage = Stage::Pause(Pause::Hold { since: at, log });
        } else if let Some(log) = self.pause_log() {
            if up {
                log.reconnected = log.disconnected;
            } else {
                log.disconnected = true;
                log.reconnected = false;
            }
        }
    }

    pub(super) fn pause_log(&mut self) -> Option<&mut PauseLog> {
        match &mut self.stage {
            Stage::Pause(
                Pause::Hold { log, .. } | Pause::Resume { log, .. } | Pause::Pw { log, .. },
            ) => Some(log),
            _ => None,
        }
    }

    /// The pause's measurements, in check order before `PW nach Pause`.
    fn pause_measured(&mut self, log: &PauseLog) {
        let answers = if log.statuses > 0 {
            format!("ja, {} Statusmeldungen", log.statuses)
        } else {
            "nein".to_string()
        };
        self.check(PAUSE, ANSWERS, Outcome::Measured, answers);
        let rpm = match (log.rpm_zero, log.rpm_start, log.rpm_last) {
            (true, ..) => "0 (Stillstand)".to_string(),
            (false, start, Some(last)) => format!("fiel von {} auf {last}", start.unwrap_or(last)),
            (false, _, None) => "kein Status".to_string(),
        };
        self.check(PAUSE, RPM, Outcome::Measured, rpm);
        let targets = log.targets.map_or("kein Status".to_string(), |(lo, hi)| {
            if lo == hi {
                format!("{lo} W")
            } else {
                format!("{lo}–{hi} W")
            }
        });
        self.check(PAUSE, TARGETS, Outcome::Measured, targets);
        let link = match (log.disconnected, log.reconnected, log.cm) {
            (false, _, _) => "blieb bestehen",
            (true, true, true) => "abgerissen und wieder da, neues CM",
            (true, true, false) => "abgerissen und wieder da, ohne neues CM",
            (true, false, _) => "abgerissen, nicht wieder da",
        };
        self.check(PAUSE, LINK, Outcome::Measured, link.to_string());
    }

    /// In the stop window and during the pause all four are running. Once the pause
    /// is over its measurements stand, and only `PW nach Pause` runs.
    pub(super) fn abort_pause(&mut self, p: Pause) {
        let labels: &[&str] = match p {
            Pause::Stop { .. } | Pause::Hold { .. } => {
                &[ANSWERS, RPM, TARGETS, LINK, PW_AFTER_PAUSE]
            }
            Pause::Resume { log, .. } | Pause::Pw { log, .. } => {
                self.pause_measured(&log);
                &[PW_AFTER_PAUSE]
            }
        };
        for label in labels {
            self.check(PAUSE, label, Outcome::NotChecked, ABORTED.to_string());
        }
    }

    /// `jump`: `AFTER_PAUSE` set at the first status with rpm above 0; `None` when no
    /// such status came.
    fn close_pause(
        &mut self,
        log: PauseLog,
        jump: Option<Jump>,
        at: Duration,
        out: &mut TestOutput,
    ) {
        self.pause_measured(&log);
        let (outcome, detail) = match jump {
            Some(j) => self.grade(&j, self.timing.arrive_after_pause),
            // The rider did not pedal again: not checked, as for any missing action.
            None => (
                Outcome::NotChecked,
                "kein Status mit Trittfrequenz nach der Pause".to_string(),
            ),
        };
        self.check(PAUSE, PW_AFTER_PAUSE, outcome, detail);
        self.next_step(StepId::Pause, at, out);
    }
}
