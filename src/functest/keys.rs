//! Extra checks, part one: the keypad on the modem lines, one window per key.

use std::time::Duration;

use super::{ABORTED, EXTRAS, EXTRAS_TITLE, FunctionTest, Stage, StepId, TestOutput, over};
use crate::functest_report::Outcome;
use crate::keypad::{Key, KeyEvent};

/// The keys in their order, with the names the rider sees.
const KEYS: [(Key, &str); 4] = [
    (Key::Up, "HOCH"),
    (Key::Down, "RUNTER"),
    (Key::Left, "LINKS"),
    (Key::Right, "RECHTS"),
];

#[derive(Clone, Copy, Debug)]
pub(super) struct Keys {
    /// The key asked for now, in `KEYS`.
    pub(super) index: usize,
    pub(super) since: Duration,
    /// Each key came in its own window.
    pressed: [bool; 4],
    /// Some key came in this step at all.
    any: bool,
}

impl FunctionTest {
    /// Opens the extra checks: the keys when the server reads the keypad, else the
    /// recovery button right away.
    pub(super) fn enter_extras(&mut self, at: Duration, out: &mut TestOutput) {
        out.marks.push(format!("Schritt 6: {EXTRAS_TITLE}"));
        if self.keypad {
            self.start_key(
                Keys {
                    index: 0,
                    since: at,
                    pressed: [false; 4],
                    any: false,
                },
                out,
            );
        } else {
            self.check(
                EXTRAS,
                "Tastenfeld",
                Outcome::NotChecked,
                "kein Tastenfeld verbunden".to_string(),
            );
            self.next_step(StepId::Keys, at, out);
        }
    }

    fn start_key(&mut self, keys: Keys, out: &mut TestOutput) {
        self.stage = Stage::Keys(keys);
        let name = KEYS[keys.index].1;
        self.instruct(&format!("Drücke die Taste {name}."), out);
    }

    /// A press of the key asked for closes its window at once.
    pub(super) fn on_key(&mut self, event: KeyEvent, at: Duration, out: &mut TestOutput) {
        let (Stage::Keys(mut keys), KeyEvent::Press(key)) = (self.stage, event) else {
            return;
        };
        keys.any = true;
        if key == KEYS[keys.index].0 {
            keys.pressed[keys.index] = true;
            return self.next_key(keys, at, out);
        }
        self.stage = Stage::Keys(keys);
    }

    pub(super) fn keys_time(&mut self, keys: Keys, at: Duration, out: &mut TestOutput) {
        if over(at, keys.since, self.timing.key_window) {
            self.next_key(keys, at, out);
        }
    }

    fn next_key(&mut self, keys: Keys, at: Duration, out: &mut TestOutput) {
        if keys.index + 1 < KEYS.len() {
            self.start_key(
                Keys {
                    index: keys.index + 1,
                    since: at,
                    ..keys
                },
                out,
            );
        } else {
            self.grade_keys(&keys, KEYS.len());
            self.next_step(StepId::Keys, at, out);
        }
    }

    /// The first `count` keys: no key at all in the step means the rider did nothing,
    /// so not checked; otherwise a missing key fails.
    fn grade_keys(&mut self, keys: &Keys, count: usize) {
        for (i, (_, name)) in KEYS.iter().enumerate().take(count) {
            let (outcome, detail) = if !keys.any {
                (Outcome::NotChecked, "keine Taste gedrückt")
            } else if keys.pressed[i] {
                (Outcome::Passed, "erkannt")
            } else {
                (Outcome::Failed, "nicht erkannt")
            };
            self.check(
                EXTRAS,
                &format!("Taste {name}"),
                outcome,
                detail.to_string(),
            );
        }
    }

    /// Finished windows are graded, the open one is not checked, later keys are left out.
    pub(super) fn abort_keys(&mut self, keys: Keys) {
        self.grade_keys(&keys, keys.index);
        let name = KEYS[keys.index].1;
        self.check(
            EXTRAS,
            &format!("Taste {name}"),
            Outcome::NotChecked,
            ABORTED.to_string(),
        );
    }
}
