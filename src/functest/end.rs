//! Last step, "Ende": the session stops and keeps the minimum; checks that it arrives.

use std::time::Duration;

use super::{END, FunctionTest, Stage, StepId, TestOutput, closes, secs};
use crate::functest_report::Outcome;
use crate::protocol::{DeviceLimits, Status};
use crate::session::Input;

const SAY_END: &str = "Fertig. Du kannst aufhören zu treten.";

impl FunctionTest {
    pub(super) fn enter_end(&mut self, at: Duration, out: &mut TestOutput) {
        self.stage = Stage::End {
            since: at,
            seen: false,
        };
        out.marks.push(format!("Schritt {}: {END}", self.steps()));
        self.forward(Input::Stop, out);
        self.instruct(SAY_END, out);
    }

    pub(super) fn end_status(
        &mut self,
        since: Duration,
        status: Status,
        at: Duration,
        out: &mut TestOutput,
    ) {
        self.stage = Stage::End { since, seen: true };
        self.forward(Input::Status { status, at }, out);
        if status.target_watts == DeviceLimits::default().min {
            let detail = format!("nach {:.1} s", secs(at.saturating_sub(since)));
            self.check(END, "Minimum am Ende", Outcome::Passed, detail);
            self.next_step(StepId::End, at, out);
        }
    }

    pub(super) fn end_time(
        &mut self,
        since: Duration,
        seen: bool,
        at: Duration,
        out: &mut TestOutput,
    ) {
        if !closes(at, since, self.timing.end_wait, seen) {
            return;
        }
        let detail = self.last.map_or("kein Status".to_string(), |s| {
            format!("Gerät blieb bei {} W", s.target_watts)
        });
        self.check(END, "Minimum am Ende", Outcome::Failed, detail);
        self.next_step(StepId::End, at, out);
    }
}
