//! Aborting in any step: the running check is not checked, the minimum goes out, and
//! the report is marked as aborted. Checks not begun are left out.

use super::connect::Connect;
use super::limits::{LIMITS, Limits};
use super::{ABORTED, CONNECT, CONTROL, END, FunctionTest, LIMITS_TITLE, Stage, TestOutput};
use crate::functest_report::Outcome;
use crate::protocol::DeviceLimits;
use crate::session::Input;

impl FunctionTest {
    /// Does nothing once the test is done.
    pub(super) fn abort(&mut self, out: &mut TestOutput) {
        let running = |group: &str, label: String| Some((group.to_string(), label));
        let check = match self.stage {
            Stage::Done => return,
            Stage::Connect(Connect::WaitRpm) => running(CONNECT, "Gerät erreichbar".into()),
            Stage::Connect(Connect::Handshake { .. }) => running(CONNECT, "CM bestätigt".into()),
            Stage::Connect(Connect::FirstStatus { .. }) if self.session.is_none() => {
                running(CONNECT, "Soll beim Verbinden".into())
            }
            Stage::Connect(Connect::FirstStatus { .. }) => None,
            Stage::Control(j) => running(CONTROL, format!("{} W", j.target)),
            Stage::Limits(Limits::Value { index, .. }) => {
                running(LIMITS_TITLE, format!("PW {}", LIMITS[index]))
            }
            Stage::Limits(Limits::Warn { .. } | Limits::Restore { .. }) => None,
            Stage::Override(o) => {
                self.abort_override(o);
                None
            }
            Stage::Pause(p) => {
                self.abort_pause(p);
                None
            }
            Stage::Keys(k) => {
                self.abort_keys(k);
                None
            }
            Stage::Recovery(r) => {
                self.abort_recovery(r);
                None
            }
            Stage::End { .. } => running(END, "Minimum am Ende".into()),
        };
        if let Some((group, label)) = check {
            self.check(&group, &label, Outcome::NotChecked, ABORTED.to_string());
        }
        out.marks.push(ABORTED.to_string());
        // Out of the step first: during "Grenzen" `forward` would drop the minimum.
        self.stage = Stage::Done;
        if self.session.is_some() {
            self.forward(Input::Stop, out);
        } else {
            self.set_power(DeviceLimits::default().min, out);
        }
        self.finish_report(true, out);
    }
}
