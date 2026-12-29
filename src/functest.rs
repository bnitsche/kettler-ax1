//! Guided device function test: a pure state machine like `Session`. No I/O, no
//! clock: time since the test start is an input. It drives a real free-ride `Session`
//! and records what the device did as `Check`s.
//!
//! This file holds the public API, the step order and the shared helpers; each step
//! lives in its own file below `functest/`.

mod abort;
mod connect;
mod control;
mod end;
mod jump;
mod keys;
mod limits;
mod override_step;
mod pause;
mod recovery;

use std::time::Duration;

use serde::Serialize;

use crate::functest_report::{Check, Outcome, Report, summarize};
use crate::keypad::KeyEvent;
use crate::monitor::TraceKind;
use crate::protocol::Status;
use crate::session::{Input, Session};
use connect::{Connect, SAY_PEDAL, first_status_wait};
use jump::{Jump, pw_hold};
use keys::Keys;
use limits::Limits;
use override_step::{Override, press_window};
use pause::Pause;
use recovery::Recovery;

pub struct Timing {
    pub connect_wait: Duration,
    pub handshake_wait: Duration,
    pub jump_hold: Duration,
    pub limit_hold: Duration,
    pub confirm_wait: Duration,
    pub press_window: Duration,
    pub release_window: Duration,
    pub stop_wait: Duration,
    pub pause_hold: Duration,
    pub resume_window: Duration,
    pub key_window: Duration,
    pub recovery_window: Duration,
    pub end_wait: Duration,
    pub arrive: Duration,
    pub arrive_after_pause: Duration,
}

impl Timing {
    pub const REAL: Timing = Timing {
        connect_wait: Duration::from_secs(60),
        handshake_wait: Duration::from_secs(10),
        jump_hold: Duration::from_secs(15),
        limit_hold: Duration::from_secs(5),
        confirm_wait: Duration::from_secs(5),
        press_window: Duration::from_secs(20),
        release_window: Duration::from_secs(15),
        stop_wait: Duration::from_secs(10),
        pause_hold: Duration::from_secs(15),
        resume_window: Duration::from_secs(25),
        key_window: Duration::from_secs(5),
        recovery_window: Duration::from_secs(100),
        end_wait: Duration::from_secs(10),
        arrive: Duration::from_secs(3),
        arrive_after_pause: Duration::from_secs(5),
    };

    /// For tests and the simulator: 1/30 of `REAL`, each at least 0.5 s (the device
    /// reports every 0.5 s); the arrival limits stay at 1 s.
    #[cfg(test)]
    pub fn fast() -> Timing {
        let r = Timing::REAL;
        let f = |d: Duration| (d / 30).max(Duration::from_millis(500));
        Timing {
            connect_wait: f(r.connect_wait),
            handshake_wait: f(r.handshake_wait),
            jump_hold: f(r.jump_hold),
            limit_hold: f(r.limit_hold),
            confirm_wait: f(r.confirm_wait),
            press_window: f(r.press_window),
            release_window: f(r.release_window),
            stop_wait: f(r.stop_wait),
            pause_hold: f(r.pause_hold),
            resume_window: f(r.resume_window),
            key_window: f(r.key_window),
            recovery_window: f(r.recovery_window),
            end_wait: f(r.end_wait),
            arrive: Duration::from_secs(1),
            arrive_after_pause: Duration::from_secs(1),
        }
    }
}

#[derive(Debug, Clone)]
pub enum TestInput {
    Status(Status),
    Connected { id: String },
    Disconnected,
    Trace { kind: TraceKind, text: String },
    Key(KeyEvent),
    Tick,
    Abort,
}

#[derive(Default, Debug)]
pub struct TestOutput {
    pub power: Option<u16>,
    pub handshake: bool,
    pub marks: Vec<String>,
    pub done: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct FunctestView {
    pub step: u8,
    pub steps: u8,
    pub title: String,
    pub instruction: String,
    pub cue: u32,
    pub remaining_secs: Option<u32>,
    pub target_watts: Option<u16>,
    pub last: Option<Status>,
    pub extras: bool,
}

const CONNECT: &str = "Verbinden";
const CONTROL: &str = "Software steuert";
const LIMITS_TITLE: &str = "Grenzen";
const OVERRIDE: &str = "Übersteuern";
const PAUSE: &str = "Tretpause";
const EXTRAS_TITLE: &str = "Zusatzprüfungen";
const END: &str = "Ende";
/// Group of the extra checks.
const EXTRAS: &str = "Zusatz";
/// Mark, and the detail of the check running at an abort.
const ABORTED: &str = "abgebrochen";

/// The steps in their order. Each carries its sub-state and window start; the order
/// itself lives in `FunctionTest::next_step`. The step logic lives in one file per
/// step.
#[derive(Clone, Copy, Debug)]
enum Stage {
    Connect(Connect),
    Control(Jump),
    Limits(Limits),
    Override(Override),
    Pause(Pause),
    /// Extra checks (only with `extras`): the keypad, then the recovery button.
    Keys(Keys),
    Recovery(Recovery),
    /// `seen`: a status came in this window.
    End {
        since: Duration,
        seen: bool,
    },
    Done,
}

/// Which step just finished, for `FunctionTest::next_step`.
#[derive(Clone, Copy, Debug)]
enum StepId {
    Connect,
    Control,
    Limits,
    Override,
    Pause,
    Keys,
    Recovery,
    End,
}

pub struct FunctionTest {
    timing: Timing,
    extras: bool,
    keypad: bool,
    stage: Stage,
    session: Option<Session>,
    checks: Vec<Check>,
    report: Option<Report>,
    device_id: Option<String>,
    instruction: String,
    cue: u32,
    last: Option<Status>,
    /// Last power the test decided on.
    power: Option<u16>,
    /// Marks from `new`, handed out with the first output.
    pending: Vec<String>,
    /// Index of the "setze" mark in the current output: only the power that goes out
    /// is marked.
    power_mark: Option<usize>,
}

impl FunctionTest {
    pub fn new(extras: bool, keypad: bool, timing: Timing) -> Self {
        Self {
            timing,
            extras,
            keypad,
            stage: Stage::Connect(Connect::WaitRpm),
            session: None,
            checks: Vec::new(),
            report: None,
            device_id: None,
            instruction: SAY_PEDAL.to_string(),
            cue: 1,
            last: None,
            power: None,
            pending: vec![
                format!("Schritt 1: {CONNECT}"),
                format!("Anweisung: {SAY_PEDAL}"),
            ],
            power_mark: None,
        }
    }

    pub fn handle(&mut self, input: TestInput, at: Duration) -> TestOutput {
        let mut out = TestOutput {
            marks: std::mem::take(&mut self.pending),
            ..TestOutput::default()
        };
        self.power_mark = None;
        match input {
            TestInput::Status(status) => self.on_status(status, at, &mut out),
            TestInput::Connected { id } => {
                self.device_id = Some(id);
                self.forward(Input::Connected, &mut out);
                self.on_link(true, at);
            }
            TestInput::Disconnected => {
                self.forward(Input::Disconnected, &mut out);
                self.on_link(false, at);
            }
            TestInput::Trace { kind, text } => self.on_trace(kind, &text, at),
            TestInput::Tick => {
                self.forward(Input::Tick { at }, &mut out);
            }
            TestInput::Key(event) => self.on_key(event, at, &mut out),
            TestInput::Abort => self.abort(&mut out),
        }
        self.on_time(at, &mut out);
        out
    }

    pub fn view(&self, at: Duration) -> FunctestView {
        let (step, title) = self.step();
        FunctestView {
            step,
            steps: self.steps(),
            title: title.to_string(),
            instruction: self.instruction.clone(),
            cue: self.cue,
            remaining_secs: self
                .deadline()
                .map(|d| d.saturating_sub(at).as_millis().div_ceil(1000) as u32),
            target_watts: self.power,
            last: self.last,
            extras: self.extras,
        }
    }

    pub fn report(&self) -> Option<&Report> {
        self.report.as_ref()
    }

    pub fn device_id(&self) -> Option<&str> {
        self.device_id.as_deref()
    }

    pub fn into_session(self) -> Option<Session> {
        self.session
    }

    fn steps(&self) -> u8 {
        if self.extras { 7 } else { 6 }
    }

    fn step(&self) -> (u8, &'static str) {
        match self.stage {
            Stage::Connect(_) => (1, CONNECT),
            Stage::Control(_) => (2, CONTROL),
            Stage::Limits(_) => (3, LIMITS_TITLE),
            Stage::Override(_) => (4, OVERRIDE),
            Stage::Pause(_) => (5, PAUSE),
            Stage::Keys(_) | Stage::Recovery(_) => (6, EXTRAS_TITLE),
            Stage::End { .. } | Stage::Done => (self.steps(), END),
        }
    }

    /// End of the current timed window.
    fn deadline(&self) -> Option<Duration> {
        let t = &self.timing;
        match self.stage {
            Stage::Connect(Connect::WaitRpm) => Some(t.connect_wait),
            Stage::Connect(Connect::Handshake { since, .. }) => Some(since + t.handshake_wait),
            Stage::Connect(Connect::FirstStatus { since }) => Some(since + first_status_wait(t)),
            Stage::Control(j) => Some(j.since + t.jump_hold),
            Stage::Limits(
                Limits::Warn { since }
                | Limits::Value { since, .. }
                | Limits::Restore { since, .. },
            ) => Some(since + t.limit_hold),
            Stage::Override(Override::Confirm { since }) => Some(since + t.confirm_wait),
            Stage::Override(Override::Press(p)) => Some(p.since + press_window(t, p.down)),
            Stage::Override(Override::Pw(j)) => Some(j.since + pw_hold(t, t.arrive)),
            Stage::Pause(Pause::Stop { since, .. }) => Some(since + t.stop_wait),
            Stage::Pause(Pause::Hold { since, .. }) => Some(since + t.pause_hold),
            Stage::Pause(Pause::Resume { since, .. }) => Some(since + t.resume_window),
            Stage::Pause(Pause::Pw { jump, .. }) => {
                Some(jump.since + pw_hold(t, t.arrive_after_pause))
            }
            Stage::Keys(k) => Some(k.since + t.key_window),
            Stage::Recovery(Recovery::Wait { since, .. } | Recovery::Running { since, .. }) => {
                Some(since + t.recovery_window)
            }
            Stage::Recovery(Recovery::After { since, .. }) => Some(since + t.resume_window),
            Stage::Recovery(Recovery::Pw { jump, .. }) => {
                Some(jump.since + pw_hold(t, t.arrive_after_pause))
            }
            Stage::End { since, .. } => Some(since + t.end_wait),
            Stage::Done => None,
        }
    }

    /// Order of the steps; the extra checks only with `extras`.
    fn next_step(&mut self, finished: StepId, at: Duration, out: &mut TestOutput) {
        match finished {
            StepId::Connect => self.enter_control(at, out),
            StepId::Control => self.enter_limits(at, out),
            StepId::Limits => self.enter_override(at, out),
            StepId::Override => self.enter_pause(at, out),
            StepId::Pause if self.extras => self.enter_extras(at, out),
            StepId::Pause | StepId::Recovery => self.enter_end(at, out),
            StepId::Keys => self.enter_recovery(at, out),
            StepId::End => self.finish(out),
        }
    }

    fn on_status(&mut self, status: Status, at: Duration, out: &mut TestOutput) {
        self.last = Some(status);
        match self.stage {
            Stage::Connect(c) => self.connect_status(c, status, at, out),
            Stage::Control(_) => self.control_status(status, at, out),
            Stage::Limits(limits) => self.limits_status(limits, status, at, out),
            Stage::Override(_) => self.override_status(status, at, out),
            Stage::Pause(_) => self.pause_status(status, at, out),
            Stage::Keys(_) => self.forward(Input::Status { status, at }, out),
            Stage::Recovery(_) => self.recovery_status(status, at, out),
            Stage::End { since, .. } => self.end_status(since, status, at, out),
            Stage::Done => {
                self.forward(Input::Status { status, at }, out);
            }
        }
    }

    fn on_trace(&mut self, kind: TraceKind, text: &str, at: Duration) {
        if kind == TraceKind::Sent
            && text == "CM"
            && let Some(log) = self.pause_log()
        {
            log.cm = true;
        }
        if kind == TraceKind::Sent
            && text == "CM"
            && let Some(log) = self.recovery_log()
        {
            log.cm = true;
        }
        self.connect_trace(kind, text, at);
    }

    /// Closes windows whose time is up.
    fn on_time(&mut self, at: Duration, out: &mut TestOutput) {
        match self.stage {
            Stage::Connect(c) => self.connect_time(c, at, out),
            Stage::Control(j) => self.control_time(j, at, out),
            Stage::Limits(limits) => self.limits_time(limits, at, out),
            Stage::Override(o) => self.override_time(o, at, out),
            Stage::Pause(p) => self.pause_time(p, at, out),
            Stage::Keys(k) => self.keys_time(k, at, out),
            Stage::Recovery(r) => self.recovery_time(r, at, out),
            Stage::End { since, seen } => self.end_time(since, seen, at, out),
            Stage::Done => {}
        }
    }

    fn finish(&mut self, out: &mut TestOutput) {
        self.finish_report(false, out);
    }

    fn finish_report(&mut self, aborted: bool, out: &mut TestOutput) {
        self.stage = Stage::Done;
        let checks = std::mem::take(&mut self.checks);
        self.report = Some(Report {
            summary: summarize(&checks, aborted),
            aborted,
            checks,
        });
        out.done = true;
    }

    /// Hands `input` to the session and sends what it decides, except during
    /// "Grenzen", where the raw values rule.
    fn forward(&mut self, input: Input, out: &mut TestOutput) {
        let Some(session) = self.session.as_mut() else {
            return;
        };
        let Some(w) = session.handle(input).send_power else {
            return;
        };
        let desired = session.desired_watts();
        if matches!(self.stage, Stage::Limits(_)) {
            return;
        }
        if let Some(j) = self.jump_mut()
            && w == j.target
            && w == desired
            && j.arrived.is_none()
        {
            j.resent = true;
        }
        self.set_power(w, out);
    }

    fn set_power(&mut self, watts: u16, out: &mut TestOutput) {
        self.power = Some(watts);
        out.power = Some(watts);
        // A later decision in the same call replaces the earlier one.
        if let Some(i) = self.power_mark.take() {
            out.marks.remove(i);
        }
        self.power_mark = Some(out.marks.len());
        out.marks
            .push(format!("Schritt {}: setze {watts} W", self.step().0));
    }

    fn instruct(&mut self, text: &str, out: &mut TestOutput) {
        if self.instruction != text {
            self.instruction = text.to_string();
            self.cue += 1;
            out.marks.push(format!("Anweisung: {text}"));
        }
    }

    fn check(&mut self, group: &str, label: &str, outcome: Outcome, detail: String) {
        self.checks.push(Check {
            group: group.to_string(),
            label: label.to_string(),
            outcome,
            detail,
        });
    }
}

/// `hold` has passed since `since`.
fn over(at: Duration, since: Duration, hold: Duration) -> bool {
    at.saturating_sub(since) >= hold
}

/// A window that measures the device waits for one status, at most twice as long:
/// with short windows (`Timing::fast`) it could otherwise pass between two statuses.
fn closes(at: Duration, since: Duration, hold: Duration, seen: bool) -> bool {
    over(at, since, hold) && (seen || over(at, since, hold * 2))
}

fn secs(d: Duration) -> f64 {
    d.as_secs_f64()
}

#[cfg(test)]
mod tests;
