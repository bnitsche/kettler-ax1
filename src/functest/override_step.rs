//! Step 4, "Übersteuern": cockpit presses, and `PW` after them.

use std::time::Duration;

use super::jump::{Jump, pw_hold};
use super::{ABORTED, FunctionTest, OVERRIDE, Stage, StepId, TestOutput, Timing, closes, over};
use crate::functest_report::Outcome;
use crate::protocol::Status;
use crate::session::Input;

/// Set before the cockpit press, then after it.
const OVERRIDE_START: u16 = 100;
const OVERRIDE_PW: u16 = 120;

const SAY_PRESS_UP: &str = "Drücke am Cockpit zweimal Watt hoch.";
const SAY_OVERRIDE_PW: &str = "Weitertreten. Die Software stellt 120 Watt ein.";
const SAY_PRESS_DOWN: &str = "Drücke am Cockpit einmal Watt runter.";

const UP: &str = "Übersteuerung erkannt";
const DOWN: &str = "Übersteuerung nach unten erkannt";
const PW_AFTER_OVERRIDE: &str = "PW nach Übersteuerung";

const NOTHING_PRESSED: &str = "am Gerät wurde nichts verstellt";

#[derive(Clone, Copy, Debug)]
pub(super) enum Override {
    /// `OVERRIDE_START` set; waits for it in a status, at most `confirm_wait`.
    Confirm { since: Duration },
    /// The rider presses at the cockpit (`down`: once down, else twice up).
    Press(Press),
    /// `OVERRIDE_PW` set after the press, graded like a jump.
    Pw(Jump),
}

/// A window for a cockpit press; no `Adjust` is sent in it.
#[derive(Clone, Copy, Debug)]
pub(super) struct Press {
    pub(super) down: bool,
    pub(super) since: Duration,
    /// The value the test set before the window.
    reference: u16,
    /// Device target at the window start, and the last one in the window.
    start: Option<u16>,
    device: Option<u16>,
}

impl FunctionTest {
    /// After "Grenzen" the session's link may hold a value the device never got (the
    /// session's sends were dropped while the raw values ruled), so this step begins
    /// with a fresh `Adjust` to `OVERRIDE_START`.
    pub(super) fn enter_override(&mut self, at: Duration, out: &mut TestOutput) {
        self.stage = Stage::Override(Override::Confirm { since: at });
        out.marks.push(format!("Schritt 4: {OVERRIDE}"));
        self.adjust_to(OVERRIDE_START, out);
    }

    pub(super) fn override_status(&mut self, status: Status, at: Duration, out: &mut TestOutput) {
        self.forward(Input::Status { status, at }, out);
        let Stage::Override(o) = &mut self.stage else {
            return;
        };
        match o {
            Override::Confirm { .. } if status.target_watts == OVERRIDE_START => {
                self.start_press(false, at, out);
            }
            Override::Confirm { .. } => {}
            Override::Press(p) => p.device = Some(status.target_watts),
            Override::Pw(j) => {
                j.track(&status, at);
                if j.arrived.is_some() {
                    let j = *j;
                    self.close_override_pw(j, at, out);
                }
            }
        }
    }

    pub(super) fn override_time(&mut self, o: Override, at: Duration, out: &mut TestOutput) {
        let t = &self.timing;
        match o {
            Override::Confirm { since } if over(at, since, t.confirm_wait) => {
                self.start_press(false, at, out);
            }
            Override::Press(p)
                if closes(at, p.since, press_window(t, p.down), p.device.is_some()) =>
            {
                self.close_press(p, at, out);
            }
            Override::Pw(j) if closes(at, j.since, pw_hold(t, t.arrive), j.device.is_some()) => {
                self.close_override_pw(j, at, out);
            }
            _ => {}
        }
    }

    /// Opens the window for a cockpit press: twice up after `OVERRIDE_START`, once down
    /// after `OVERRIDE_PW`.
    fn start_press(&mut self, down: bool, at: Duration, out: &mut TestOutput) {
        self.stage = Stage::Override(Override::Press(Press {
            down,
            since: at,
            reference: if down { OVERRIDE_PW } else { OVERRIDE_START },
            start: self.last.map(|s| s.target_watts),
            device: None,
        }));
        self.instruct(if down { SAY_PRESS_DOWN } else { SAY_PRESS_UP }, out);
    }

    /// Recognized: the session took the device's new target as an override, both as
    /// shown and as wanted. Taken over instead (the session still wants the reference)
    /// fails.
    fn close_press(&mut self, p: Press, at: Duration, out: &mut TestOutput) {
        let label = if p.down { DOWN } else { UP };
        let (outcome, detail) = match p.device {
            None => (Outcome::NotChecked, "kein Status".to_string()),
            Some(w) if Some(w) == p.start => (Outcome::NotChecked, NOTHING_PRESSED.to_string()),
            Some(w) => {
                let recognized = w != p.reference
                    && self
                        .session
                        .as_ref()
                        .is_some_and(|s| s.view().target_watts == w && s.desired_watts() == w);
                if recognized {
                    (Outcome::Passed, format!("Gerät {w} W"))
                } else {
                    (
                        Outcome::Failed,
                        format!(
                            "Gerät meldete {w} W, Software hielt es nicht für eine Übersteuerung"
                        ),
                    )
                }
            }
        };
        self.check(OVERRIDE, label, outcome, detail);
        if p.down {
            self.next_step(StepId::Override, at, out);
        } else {
            self.stage = Stage::Override(Override::Pw(Jump::new(0, OVERRIDE_PW, at)));
            self.instruct(SAY_OVERRIDE_PW, out);
            self.adjust_to(OVERRIDE_PW, out);
        }
    }

    /// The press while it is awaited (`Confirm` prepares the first one), else `PW`.
    pub(super) fn abort_override(&mut self, o: Override) {
        let label = match o {
            Override::Confirm { .. } => UP,
            Override::Press(p) if p.down => DOWN,
            Override::Press(_) => UP,
            Override::Pw(_) => PW_AFTER_OVERRIDE,
        };
        self.check(OVERRIDE, label, Outcome::NotChecked, ABORTED.to_string());
    }

    fn close_override_pw(&mut self, j: Jump, at: Duration, out: &mut TestOutput) {
        let (outcome, detail) = self.grade(&j, self.timing.arrive);
        self.check(OVERRIDE, PW_AFTER_OVERRIDE, outcome, detail);
        self.start_press(true, at, out);
    }
}

pub(super) fn press_window(t: &Timing, down: bool) -> Duration {
    if down {
        t.release_window
    } else {
        t.press_window
    }
}
