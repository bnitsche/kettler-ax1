//! Step 1, "Verbinden": waits for pedalling, forces a fresh handshake and reads the
//! device's target before the first `PW`.

use std::time::Duration;

use super::{CONNECT, FunctionTest, Stage, StepId, TestOutput, Timing, over, secs};
use crate::functest_report::Outcome;
use crate::monitor::TraceKind;
use crate::protocol::{DeviceLimits, Status};
use crate::session::{Input, Phase, Session};

pub(super) const SAY_PEDAL: &str = "Fang an zu treten, etwa 60 bis 80 Umdrehungen.";
const SAY_HANDSHAKE: &str = "Weitertreten. Die Verbindung wird neu aufgebaut.";

#[derive(Clone, Copy, Debug)]
pub(super) enum Connect {
    /// Since the test start, for a status with rpm above 0.
    WaitRpm,
    /// A fresh handshake was requested at `since`; counts `CM`s until one gets `ACK` (or `RUN`, as an Ergoracer GT answers).
    Handshake {
        since: Duration,
        attempts: u32,
        after_cm: bool,
    },
    /// `CM` settled at `since`; the next status shows the device's target. Stays until
    /// the session is active (a status with rpm above 0), so the first jump's `Adjust`
    /// is not lost.
    FirstStatus { since: Duration },
}

impl FunctionTest {
    pub(super) fn connect_status(
        &mut self,
        c: Connect,
        status: Status,
        at: Duration,
        out: &mut TestOutput,
    ) {
        match c {
            Connect::WaitRpm if status.rpm > 0 => {
                self.check(
                    CONNECT,
                    "Gerät erreichbar",
                    Outcome::Passed,
                    format!("nach {:.1} s", secs(at)),
                );
                self.stage = Stage::Connect(Connect::Handshake {
                    since: at,
                    attempts: 0,
                    after_cm: false,
                });
                out.handshake = true;
                out.marks.push("Schritt 1: neuer Handshake".to_string());
                self.instruct(SAY_HANDSHAKE, out);
            }
            Connect::FirstStatus { .. } => {
                if self.session.is_none() {
                    self.check(
                        CONNECT,
                        "Soll beim Verbinden",
                        Outcome::Measured,
                        format!("{} W", status.target_watts),
                    );
                    self.check_id();
                    let mut session = Session::new(None, DeviceLimits::default());
                    session.handle(Input::Connected);
                    self.session = Some(session);
                }
                self.forward(Input::Status { status, at }, out);
                // A session still waiting (rpm 0) would drop the first jump's `Adjust`.
                if self
                    .session
                    .as_ref()
                    .is_some_and(|s| s.phase() == Phase::Active)
                {
                    self.next_step(StepId::Connect, at, out);
                }
            }
            _ => {}
        }
    }

    pub(super) fn connect_trace(&mut self, kind: TraceKind, text: &str, at: Duration) {
        let Stage::Connect(Connect::Handshake {
            since,
            mut attempts,
            mut after_cm,
        }) = self.stage
        else {
            return;
        };
        match kind {
            TraceKind::Sent => {
                after_cm = text == "CM";
                if after_cm {
                    attempts += 1;
                }
            }
            TraceKind::Received if after_cm && matches!(text, "ACK" | "RUN") => {
                let detail = if text == "RUN" {
                    format!("nach {attempts} Versuch(en), Antwort RUN")
                } else {
                    format!("nach {attempts} Versuch(en)")
                };
                self.check(CONNECT, "CM bestätigt", Outcome::Passed, detail);
                self.stage = Stage::Connect(Connect::FirstStatus { since: at });
                return;
            }
            _ => {}
        }
        self.stage = Stage::Connect(Connect::Handshake {
            since,
            attempts,
            after_cm,
        });
    }

    pub(super) fn connect_time(&mut self, c: Connect, at: Duration, out: &mut TestOutput) {
        let t = &self.timing;
        match c {
            Connect::WaitRpm if at >= t.connect_wait => {
                let detail = format!(
                    "kein Status mit Trittfrequenz in {} s",
                    t.connect_wait.as_secs()
                );
                self.check(CONNECT, "Gerät erreichbar", Outcome::Failed, detail);
                self.finish(out);
            }
            Connect::Handshake {
                since, attempts, ..
            } if over(at, since, t.handshake_wait) => {
                let detail = format!("kein ACK nach {attempts} Versuch(en)");
                self.check(CONNECT, "CM bestätigt", Outcome::Failed, detail);
                self.stage = Stage::Connect(Connect::FirstStatus { since: at });
            }
            Connect::FirstStatus { since } if over(at, since, first_status_wait(t)) => {
                if self.session.is_some() {
                    // Statuses came, but none with rpm above 0: go on all the same.
                    return self.next_step(StepId::Connect, at, out);
                }
                self.check(
                    CONNECT,
                    "Soll beim Verbinden",
                    Outcome::NotChecked,
                    "kein Status".to_string(),
                );
                self.check_id();
                self.finish(out);
            }
            _ => {}
        }
    }

    fn check_id(&mut self) {
        let id = self
            .device_id
            .clone()
            .unwrap_or_else(|| "unbekannt".to_string());
        self.check(CONNECT, "Kennung", Outcome::Measured, id);
    }
}

/// How long "Verbinden" waits for the status after `CM`: twice `handshake_wait`, so a
/// short wait (`Timing::fast`) cannot pass between two statuses.
pub(super) fn first_status_wait(t: &Timing) -> Duration {
    t.handshake_wait * 2
}
