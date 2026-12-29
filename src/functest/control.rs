//! Step 2, "Software steuert": a series of jumps set through the session.

use std::time::Duration;

use super::jump::Jump;
use super::{CONTROL, FunctionTest, Stage, StepId, TestOutput, closes, secs};
use crate::functest_report::Outcome;
use crate::protocol::Status;
use crate::session::Input;

/// Targets of "Software steuert", in this order.
pub(super) const JUMPS: [u16; 5] = [100, 150, 80, 200, 100];

const SAY_CONTROL: &str =
    "Gleichmäßig weitertreten. Die Software stellt jetzt verschiedene Wattwerte ein.";

impl FunctionTest {
    pub(super) fn enter_control(&mut self, at: Duration, out: &mut TestOutput) {
        out.marks.push(format!("Schritt 2: {CONTROL}"));
        self.start_jump(0, at, out);
        self.instruct(SAY_CONTROL, out);
    }

    fn start_jump(&mut self, index: usize, at: Duration, out: &mut TestOutput) {
        let target = JUMPS[index];
        self.stage = Stage::Control(Jump::new(index, target, at));
        self.adjust_to(target, out);
    }

    pub(super) fn control_status(&mut self, status: Status, at: Duration, out: &mut TestOutput) {
        self.forward(Input::Status { status, at }, out);
        if let Stage::Control(j) = &mut self.stage {
            j.track(&status, at);
        }
    }

    pub(super) fn control_time(&mut self, j: Jump, at: Duration, out: &mut TestOutput) {
        if !closes(at, j.since, self.timing.jump_hold, j.device.is_some()) {
            return;
        }
        self.close_jump(j);
        if j.index + 1 < JUMPS.len() {
            self.start_jump(j.index + 1, at, out);
        } else {
            self.next_step(StepId::Control, at, out);
        }
    }

    fn close_jump(&mut self, j: Jump) {
        let label = format!("{} W", j.target);
        let (outcome, detail) = self.grade(&j, self.timing.arrive);
        self.check(CONTROL, &label, outcome, detail);
        let follows = j.follows.map_or("nicht erreicht".to_string(), |t| {
            format!("nach {:.1} s", secs(t))
        });
        self.check(
            CONTROL,
            &format!("Ist-Watt bei {label}"),
            Outcome::Measured,
            follows,
        );
    }
}
