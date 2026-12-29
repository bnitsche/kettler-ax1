use super::*;
use crate::keypad::Key;
use crate::session::Phase;

const STEP_MS: u64 = 100;
const STATUS_MS: u64 = 500;
/// Statuses of the fake's recovery measurement, and the result in its pulse field.
const RECOVERY_STATUSES: u32 = 4;
const RECOVERY_RESULT: u16 = 106;

/// What the rider does when an instruction appears.
#[derive(Clone, Copy)]
struct Rider {
    presses: bool,
    pauses: bool,
    resumes: bool,
    /// The device goes silent and drops the link in the pause, and reconnects with `CM`.
    drops: bool,
    /// Presses the keypad key asked for.
    keys: bool,
    /// Presses the recovery button and keeps pedalling.
    recovers: bool,
    /// Stops pedalling, but the flywheel coasts: rpm falls slowly and never reaches 0.
    coasts: bool,
}

impl Rider {
    const NONE: Rider = Rider {
        presses: false,
        pauses: false,
        resumes: false,
        drops: false,
        keys: false,
        recovers: false,
        coasts: false,
    };
    const ALL: Rider = Rider {
        presses: true,
        pauses: true,
        resumes: true,
        drops: false,
        keys: true,
        recovers: true,
        coasts: false,
    };
}

/// A small device model: takes sent power (unless `ignore_pw`), actual watts follow
/// at once, a status every 0.5 s; answers a handshake request with `CM`/`ACK`.
struct FakeErgo {
    now_ms: u64,
    rpm: u16,
    target: u16,
    ignore_pw: bool,
    /// Ignores this many sends of 100 W while the device sits at 400 W or more.
    stuck_high: u32,
    /// Takes a value only when it is sent the second time in a row.
    second_send: bool,
    /// No statuses.
    silent: bool,
    sent: Vec<u16>,
    next_status_ms: u64,
    next_tick_ms: u64,
    done: bool,
    /// (cue, instruction) after every input.
    seen: Vec<(u32, String)>,
    rider: Rider,
    /// Cue the rider last reacted to.
    acted: u32,
    /// (power, marks) of every output.
    outputs: Vec<(Option<u16>, Vec<String>)>,
    /// The rider leaves out this key.
    skip_key: Option<Key>,
    /// Statuses left in a running recovery measurement (counting down to 0).
    recovery_left: Option<u32>,
    /// The flywheel coasts: rpm falls by 1 with every status, down to 1.
    coasting: bool,
}

impl FakeErgo {
    fn new() -> Self {
        Self {
            now_ms: 0,
            rpm: 70,
            target: 25,
            ignore_pw: false,
            stuck_high: 0,
            second_send: false,
            silent: false,
            sent: Vec::new(),
            next_status_ms: STATUS_MS,
            next_tick_ms: 1000,
            done: false,
            seen: Vec::new(),
            rider: Rider::NONE,
            acted: 0,
            outputs: Vec::new(),
            skip_key: None,
            recovery_left: None,
            coasting: false,
        }
    }

    fn with_rider(rider: Rider) -> Self {
        Self {
            rider,
            ..Self::new()
        }
    }

    /// A cockpit button: the device changes its target by itself.
    fn press(&mut self, delta: i16) {
        self.target = (i32::from(self.target) + i32::from(delta)) as u16;
    }

    fn stop_pedalling(&mut self) {
        if self.rider.coasts {
            self.coasting = true;
        } else {
            self.rpm = 0;
        }
    }

    /// No statuses any more, then the link drops.
    fn go_silent(&mut self, test: &mut FunctionTest) {
        self.rpm = 0;
        self.silent = true;
        self.feed(test, TestInput::Disconnected);
    }

    fn reconnect(&mut self, test: &mut FunctionTest) {
        self.silent = false;
        self.feed(test, TestInput::Connected { id: "AX1S".into() });
        self.feed(
            test,
            TestInput::Trace {
                kind: TraceKind::Sent,
                text: "CM".into(),
            },
        );
    }

    /// The rider acts once on each new instruction.
    fn react(&mut self, test: &mut FunctionTest) {
        let v = test.view(Duration::from_millis(self.now_ms));
        if v.cue == self.acted {
            return;
        }
        self.acted = v.cue;
        let r = self.rider;
        match v.instruction.as_str() {
            "Drücke am Cockpit zweimal Watt hoch." if r.presses => {
                self.press(5);
                self.press(5);
            }
            "Drücke am Cockpit einmal Watt runter." if r.presses => self.press(-5),
            "Hör auf zu treten." if r.pauses && r.drops => self.go_silent(test),
            "Hör auf zu treten." if r.pauses => self.stop_pedalling(),
            "Drücke die Recovery-Taste und tritt dabei weiter." if r.recovers => {
                self.recovery_left = Some(RECOVERY_STATUSES);
            }
            text if r.keys && text.starts_with("Drücke die Taste ") => {
                let key = match text {
                    "Drücke die Taste HOCH." => Key::Up,
                    "Drücke die Taste RUNTER." => Key::Down,
                    "Drücke die Taste LINKS." => Key::Left,
                    "Drücke die Taste RECHTS." => Key::Right,
                    _ => panic!("unknown key in {text}"),
                };
                if self.skip_key != Some(key) {
                    self.feed(test, TestInput::Key(KeyEvent::Press(key)));
                    self.feed(test, TestInput::Key(KeyEvent::Release(key)));
                }
            }
            "Tritt wieder." if r.resumes => {
                if self.silent {
                    self.reconnect(test);
                }
                self.rpm = 70;
                self.coasting = false;
            }
            _ => {}
        }
    }

    fn status(&self) -> Status {
        let (recovery, elapsed_secs, pulse) = match self.recovery_left {
            Some(0) => (true, 0, RECOVERY_RESULT),
            Some(n) => (true, n, 95),
            None => (false, 0, 0),
        };
        Status {
            pulse,
            rpm: self.rpm,
            speed_x10: self.rpm * 35 / 10,
            distance: 0,
            target_watts: self.target,
            energy: 0,
            elapsed_secs,
            actual_watts: self.target,
            recovery,
        }
    }

    /// The status sent now; a running recovery counts down by one.
    fn next_status(&mut self) -> Status {
        let s = self.status();
        if self.coasting {
            self.rpm = (self.rpm - 1).max(1);
        }
        self.recovery_left = match self.recovery_left {
            Some(0) | None => None,
            Some(n) => Some(n - 1),
        };
        s
    }

    fn feed(&mut self, test: &mut FunctionTest, input: TestInput) {
        let at = Duration::from_millis(self.now_ms);
        let out = test.handle(input, at);
        let v = test.view(at);
        self.seen.push((v.cue, v.instruction));
        self.outputs.push((out.power, out.marks.clone()));
        if let Some(w) = out.power {
            let again = self.sent.last() == Some(&w);
            self.sent.push(w);
            let stuck = w == 100 && self.target >= 400 && self.stuck_high > 0;
            if stuck {
                self.stuck_high -= 1;
            }
            if !stuck && !self.ignore_pw && (!self.second_send || again) {
                self.target = w;
            }
        }
        self.done |= out.done;
        if out.handshake {
            self.feed(
                test,
                TestInput::Trace {
                    kind: TraceKind::Sent,
                    text: "CM".into(),
                },
            );
            self.feed(
                test,
                TestInput::Trace {
                    kind: TraceKind::Received,
                    text: "ACK".into(),
                },
            );
            self.feed(test, TestInput::Connected { id: "AX1S".into() });
        }
    }
}

fn drive(test: &mut FunctionTest, dev: &mut FakeErgo, secs: f64) {
    let end = dev.now_ms + (secs * 1000.0) as u64;
    while dev.now_ms < end && !dev.done {
        dev.now_ms += STEP_MS;
        if dev.now_ms >= dev.next_tick_ms {
            dev.next_tick_ms += 1000;
            dev.feed(test, TestInput::Tick);
        }
        if dev.now_ms >= dev.next_status_ms {
            dev.next_status_ms += STATUS_MS;
            if !dev.silent {
                let s = dev.next_status();
                dev.feed(test, TestInput::Status(s));
            }
        }
        dev.react(test);
    }
}

/// Drives in small steps until `step` is reached (or the test ends).
fn drive_to_step(test: &mut FunctionTest, dev: &mut FakeErgo, step: u8) {
    while !dev.done && test.view(Duration::from_millis(dev.now_ms)).step != step {
        drive(test, dev, 0.1);
    }
}

fn start(dev: &mut FakeErgo) -> FunctionTest {
    let mut test = FunctionTest::new(false, false, Timing::fast());
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    test
}

fn check<'a>(test: &'a FunctionTest, group: &str, label: &str) -> &'a Check {
    test.report()
        .map_or(&test.checks, |r| &r.checks)
        .iter()
        .find(|c| c.group == group && c.label == label)
        .unwrap_or_else(|| panic!("no check {group} / {label}: {:?}", test.report()))
}

fn jump_checks(test: &FunctionTest) -> Vec<Check> {
    let labels: Vec<String> = super::control::JUMPS
        .iter()
        .map(|z| format!("{z} W"))
        .collect();
    test.report()
        .map_or(&test.checks, |r| &r.checks)
        .iter()
        .filter(|c| c.group == "Software steuert" && labels.contains(&c.label))
        .cloned()
        .collect()
}

#[test]
fn fast_timing_is_short_and_keeps_arrival_windows() {
    let t = Timing::fast();
    assert!(t.arrive >= Duration::from_secs(1));
    assert!(t.arrive_after_pause >= Duration::from_secs(1));
    assert!(t.jump_hold < Timing::REAL.jump_hold);
}

#[test]
fn happy_path_passes_all_jumps() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let mut test = start(&mut dev);
    drive(&mut test, &mut dev, 40.0);
    assert!(dev.done, "not done after 40 s");
    // The whole run stays short with `fast`.
    assert!(dev.now_ms < 15_000, "took {} ms", dev.now_ms);
    let jumps = jump_checks(&test);
    assert_eq!(jumps.len(), 5, "{jumps:?}");
    for c in &jumps {
        assert_eq!(c.outcome, Outcome::Passed, "{c:?}");
    }
    assert_eq!(
        check(&test, "Verbinden", "CM bestätigt").outcome,
        Outcome::Passed
    );
    assert_eq!(
        check(&test, "Verbinden", "CM bestätigt").detail,
        "nach 1 Versuch(en)"
    );
    assert_eq!(
        check(&test, "Verbinden", "Soll beim Verbinden").outcome,
        Outcome::Measured
    );
    assert_eq!(check(&test, "Verbinden", "Kennung").detail, "AX1S");
    assert_eq!(
        check(&test, "Software steuert", "Ist-Watt bei 150 W").outcome,
        Outcome::Measured
    );
    assert_eq!(
        check(&test, "Ende", "Minimum am Ende").outcome,
        Outcome::Passed
    );
    for (group, label) in [
        ("Übersteuern", "Übersteuerung erkannt"),
        ("Übersteuern", "PW nach Übersteuerung"),
        ("Übersteuern", "Übersteuerung nach unten erkannt"),
        ("Tretpause", "PW nach Pause"),
    ] {
        let c = check(&test, group, label);
        assert_eq!(c.outcome, Outcome::Passed, "{c:?}");
    }
    assert_eq!(
        test.report().unwrap().summary,
        "Alle bewerteten Prüfpunkte bestanden."
    );
    assert_eq!(test.device_id(), Some("AX1S"));
    assert!(test.into_session().is_some());
}

#[test]
fn limits_are_sent_raw_and_measured() {
    let mut dev = FakeErgo::new();
    let mut test = start(&mut dev);
    while !dev.done && test.view(Duration::from_millis(dev.now_ms)).step != 3 {
        drive(&mut test, &mut dev, 0.1);
    }
    let before = dev.sent.len();
    while !dev.done && test.view(Duration::from_millis(dev.now_ms)).step == 3 {
        let s = test.session.as_ref().unwrap();
        assert_eq!(s.phase(), Phase::Active);
        // `Adjust` marks an override itself; a raw value taken over would change the target.
        assert_eq!(s.view().target_watts, 100, "session took a raw value");
        drive(&mut test, &mut dev, 0.1);
    }
    let raw = &dev.sent[before..];
    assert_eq!(&raw[..8], &[20, 25, 27, 33, 400, 600, 650, 100], "{raw:?}");
    drive(&mut test, &mut dev, 30.0);
    assert!(dev.done);
    let pw = check(&test, "Grenzen", "PW 650");
    assert_eq!(pw.outcome, Outcome::Measured);
    assert_eq!(pw.detail, "Gerät meldet 650 W");
    assert_eq!(
        check(&test, "Grenzen", "PW 600").detail,
        "Gerät meldet 600 W"
    );
    assert!(
        test.report()
            .unwrap()
            .checks
            .iter()
            .all(|c| c.label != "PW 450")
    );
    for c in jump_checks(&test) {
        assert_eq!(c.outcome, Outcome::Passed, "{c:?}");
    }
}

#[test]
fn ignored_restore_after_limits_does_not_leave_high_load() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    // The first 100 W after "Grenzen" and one re-send are ignored.
    dev.stuck_high = 2;
    let mut test = FunctionTest::new(false, false, Timing::REAL);
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive_to_step(&mut test, &mut dev, 3);
    let hold = Timing::REAL.limit_hold.as_millis() as u64;
    let mut high_since: Option<u64> = None;
    while !dev.done && test.view(Duration::from_millis(dev.now_ms)).step == 3 {
        drive(&mut test, &mut dev, 0.1);
        if dev.sent.last() == Some(&100) && dev.target >= 400 {
            high_since.get_or_insert(dev.now_ms);
        }
    }
    // The device is back at 100 W when the override step begins.
    assert_eq!(dev.target, 100, "{:?}", dev.sent);
    if let Some(t) = high_since {
        assert!(dev.now_ms - t <= hold, "stuck high too long: {:?}", dev.sent);
    }
    drive(&mut test, &mut dev, 600.0);
    assert!(dev.done);
    for label in ["Übersteuerung erkannt", "PW nach Übersteuerung"] {
        let c = check(&test, "Übersteuern", label);
        assert_eq!(c.outcome, Outcome::Passed, "{c:?}");
    }
}

#[test]
fn override_start_is_sent_even_when_nothing_to_adjust() {
    // Every 100 W of the restore is ignored: the override step still sends its own.
    let mut dev = FakeErgo::new();
    dev.stuck_high = 5;
    let mut test = FunctionTest::new(false, false, Timing::REAL);
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive_to_step(&mut test, &mut dev, 4);
    assert_eq!(dev.target, 100, "{:?}", dev.sent);
}

#[test]
fn ignored_pw_fails_jumps_and_still_finishes() {
    let mut dev = FakeErgo::new();
    dev.ignore_pw = true;
    let mut test = start(&mut dev);
    drive(&mut test, &mut dev, 40.0);
    assert!(dev.done, "not done");
    let jumps = jump_checks(&test);
    assert_eq!(jumps.len(), 5);
    for c in &jumps {
        assert_eq!(c.outcome, Outcome::Failed, "{c:?}");
        assert!(c.detail.contains("Gerät blieb bei 25 W"), "{c:?}");
    }
    assert!(
        test.report()
            .unwrap()
            .summary
            .starts_with("Software-Steuerung funktioniert nicht zuverlässig: 5 von 5"),
        "{}",
        test.report().unwrap().summary
    );
}

#[test]
fn cm_answered_with_run_is_confirmed() {
    let mut test = FunctionTest::new(false, false, Timing::fast());
    let dev = FakeErgo::new();
    let mut at = Duration::ZERO;
    let mut handshake = false;
    while !handshake {
        at += Duration::from_millis(500);
        handshake = test.handle(TestInput::Status(dev.status()), at).handshake;
    }
    for (kind, text) in [(TraceKind::Sent, "CM"), (TraceKind::Received, "RUN")] {
        test.handle(TestInput::Trace { kind, text: text.into() }, at);
    }
    let c = check(&test, "Verbinden", "CM bestätigt");
    assert_eq!(c.outcome, Outcome::Passed);
    assert_eq!(c.detail, "nach 1 Versuch(en), Antwort RUN");
}

#[test]
fn no_pedalling_ends_unreachable() {
    let mut dev = FakeErgo::new();
    dev.rpm = 0;
    let mut test = FunctionTest::new(false, false, Timing::REAL);
    drive(&mut test, &mut dev, 59.0);
    assert!(!dev.done);
    drive(&mut test, &mut dev, 2.0);
    assert!(dev.done);
    let c = check(&test, "Verbinden", "Gerät erreichbar");
    assert_eq!(c.outcome, Outcome::Failed);
    assert_eq!(c.detail, "kein Status mit Trittfrequenz in 60 s");
    assert!(dev.sent.is_empty(), "{:?}", dev.sent);
}

#[test]
fn cm_without_ack_fails_and_the_test_goes_on() {
    let mut test = FunctionTest::new(false, false, Timing::fast());
    let mut dev = FakeErgo::new();
    let mut at = Duration::ZERO;
    let mut handshake = false;
    while !handshake {
        at += Duration::from_millis(500);
        handshake = test.handle(TestInput::Status(dev.status()), at).handshake;
    }
    test.handle(
        TestInput::Trace {
            kind: TraceKind::Sent,
            text: "CM".into(),
        },
        at,
    );
    test.handle(
        TestInput::Trace {
            kind: TraceKind::Received,
            text: "ERROR".into(),
        },
        at,
    );
    test.handle(
        TestInput::Trace {
            kind: TraceKind::Sent,
            text: "CM".into(),
        },
        at,
    );
    // An `ACK` after another command does not confirm `CM`.
    test.handle(
        TestInput::Trace {
            kind: TraceKind::Sent,
            text: "ID".into(),
        },
        at,
    );
    test.handle(
        TestInput::Trace {
            kind: TraceKind::Received,
            text: "ACK".into(),
        },
        at,
    );
    dev.now_ms = at.as_millis() as u64;
    dev.next_status_ms = dev.now_ms + STATUS_MS;
    dev.next_tick_ms = dev.now_ms + 1000;
    drive(&mut test, &mut dev, 30.0);
    assert!(dev.done);
    let c = check(&test, "Verbinden", "CM bestätigt");
    assert_eq!(c.outcome, Outcome::Failed);
    assert_eq!(c.detail, "kein ACK nach 2 Versuch(en)");
    assert_eq!(check(&test, "Verbinden", "Kennung").detail, "unbekannt");
    assert_eq!(jump_checks(&test).len(), 5);
}

#[test]
fn cue_increments_on_new_instruction() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let mut test = start(&mut dev);
    let first = test.view(Duration::ZERO);
    assert_eq!(
        first.instruction,
        "Fang an zu treten, etwa 60 bis 80 Umdrehungen."
    );
    assert_eq!((first.step, first.steps), (1, 6));
    drive(&mut test, &mut dev, 30.0);
    assert!(dev.done);
    let mut prev = (first.cue, first.instruction);
    let mut changes = 0;
    for (cue, text) in &dev.seen {
        if *text != prev.1 {
            assert_eq!(*cue, prev.0 + 1, "{text}");
            changes += 1;
        } else {
            assert_eq!(*cue, prev.0, "{text}");
        }
        prev = (*cue, text.clone());
    }
    // Weitertreten, Software steuert, 650-W-Warnung, Grenzen, zweimal hoch, 120 Watt,
    // einmal runter, aufhören, wieder treten, Fertig.
    assert_eq!(changes, 10);
    assert_eq!(prev.1, "Fertig. Du kannst aufhören zu treten.");
}

#[test]
fn marks_power_decisions_and_instructions() {
    let mut test = FunctionTest::new(false, false, Timing::fast());
    let out = test.handle(TestInput::Tick, Duration::ZERO);
    assert!(
        out.marks
            .iter()
            .any(|m| m == "Anweisung: Fang an zu treten, etwa 60 bis 80 Umdrehungen."),
        "{:?}",
        out.marks
    );
    let mut dev = FakeErgo::new();
    let mut marks = Vec::new();
    for i in 1..200u64 {
        let s = Status {
            target_watts: dev.target,
            ..dev.status()
        };
        let at = Duration::from_millis(i * 100);
        let out = test.handle(TestInput::Status(s), at);
        if let Some(w) = out.power {
            dev.target = w;
        }
        if out.handshake {
            test.handle(
                TestInput::Trace {
                    kind: TraceKind::Sent,
                    text: "CM".into(),
                },
                at,
            );
            test.handle(
                TestInput::Trace {
                    kind: TraceKind::Received,
                    text: "ACK".into(),
                },
                at,
            );
        }
        marks.extend(out.marks);
    }
    assert!(
        marks.iter().any(|m| m == "Schritt 2: setze 150 W"),
        "{marks:?}"
    );
    assert!(
        marks
            .iter()
            .any(|m| m == "Anweisung: Weitertreten. Die Verbindung wird neu aufgebaut."),
        "{marks:?}"
    );
}

fn assert_check(test: &FunctionTest, group: &str, label: &str, outcome: Outcome, detail: &str) {
    let c = check(test, group, label);
    assert_eq!((c.outcome, c.detail.as_str()), (outcome, detail), "{c:?}");
}

const OVERRIDE: &str = "Übersteuern";
const PAUSE: &str = "Tretpause";

fn run(dev: &mut FakeErgo) -> FunctionTest {
    let mut test = start(dev);
    drive(&mut test, dev, 60.0);
    assert!(dev.done, "not done");
    test
}

#[test]
fn first_status_with_zero_rpm_still_sends_first_jump() {
    let mut dev = FakeErgo::new();
    let mut test = start(&mut dev);
    while !matches!(test.stage, Stage::Connect(Connect::FirstStatus { .. })) {
        drive(&mut test, &mut dev, 0.1);
    }
    dev.rpm = 0;
    let next = dev.next_status_ms;
    while dev.now_ms < next {
        drive(&mut test, &mut dev, 0.1);
    }
    dev.rpm = 70;
    drive(&mut test, &mut dev, 60.0);
    assert!(dev.done);
    assert!(dev.sent.contains(&100), "{:?}", dev.sent);
    let first = &jump_checks(&test)[0];
    assert_eq!(
        (first.label.as_str(), first.outcome),
        ("100 W", Outcome::Passed),
        "{first:?}"
    );
}

#[test]
fn ignored_pw_with_real_timing_reports_takeover() {
    let mut dev = FakeErgo::new();
    dev.ignore_pw = true;
    let mut test = FunctionTest::new(false, false, Timing::REAL);
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive_to_step(&mut test, &mut dev, 3);
    let jumps = jump_checks(&test);
    assert_eq!(jumps.len(), 5, "{jumps:?}");
    assert!(
        jumps
            .iter()
            .any(|c| c.detail.contains("Software übernahm 25 W")),
        "{jumps:?}"
    );
}

#[test]
fn slow_device_arrives_after_resend() {
    let mut dev = FakeErgo::new();
    dev.second_send = true;
    let mut test = FunctionTest::new(false, false, Timing::REAL);
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive_to_step(&mut test, &mut dev, 3);
    let jumps = jump_checks(&test);
    assert_eq!(jumps.len(), 5, "{jumps:?}");
    for c in &jumps {
        assert_eq!(c.outcome, Outcome::Failed, "{c:?}");
        assert!(c.detail.contains("(nach Nachsenden)"), "{c:?}");
    }
}

#[test]
fn cockpit_press_is_recognized() {
    let mut dev = FakeErgo::with_rider(Rider {
        presses: true,
        ..Rider::NONE
    });
    let test = run(&mut dev);
    assert_check(
        &test,
        OVERRIDE,
        "Übersteuerung erkannt",
        Outcome::Passed,
        "Gerät 110 W",
    );
    assert_check(
        &test,
        OVERRIDE,
        "Übersteuerung nach unten erkannt",
        Outcome::Passed,
        "Gerät 115 W",
    );
}

#[test]
fn no_cockpit_press_is_not_checked() {
    let mut dev = FakeErgo::new();
    let test = run(&mut dev);
    for label in ["Übersteuerung erkannt", "Übersteuerung nach unten erkannt"] {
        assert_check(
            &test,
            OVERRIDE,
            label,
            Outcome::NotChecked,
            "am Gerät wurde nichts verstellt",
        );
    }
    assert_eq!(
        check(&test, OVERRIDE, "PW nach Übersteuerung").outcome,
        Outcome::Passed
    );
}

#[test]
fn unconfirmed_100_then_press_fails_recognition() {
    let mut dev = FakeErgo::with_rider(Rider {
        presses: true,
        ..Rider::NONE
    });
    dev.ignore_pw = true;
    let test = run(&mut dev);
    assert_check(
        &test,
        OVERRIDE,
        "Übersteuerung erkannt",
        Outcome::Failed,
        "Gerät meldete 35 W, Software hielt es nicht für eine Übersteuerung",
    );
}

#[test]
fn pw_works_after_override() {
    let mut dev = FakeErgo::with_rider(Rider {
        presses: true,
        ..Rider::NONE
    });
    let mut test = start(&mut dev);
    drive_to_step(&mut test, &mut dev, 4);
    let before = dev.sent.len();
    drive(&mut test, &mut dev, 60.0);
    assert!(dev.done);
    assert!(dev.sent[before..].contains(&120), "{:?}", dev.sent);
    let c = check(&test, OVERRIDE, "PW nach Übersteuerung");
    assert_eq!(c.outcome, Outcome::Passed, "{c:?}");
    assert!(c.detail.starts_with("nach "), "{c:?}");
}

#[test]
fn pause_without_disconnect_passes() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let mut test = start(&mut dev);
    drive_to_step(&mut test, &mut dev, 5);
    let before = dev.sent.len();
    drive(&mut test, &mut dev, 60.0);
    assert!(dev.done);
    assert!(dev.sent[before..].contains(&90), "{:?}", dev.sent);
    let c = check(&test, PAUSE, "Antwortet in der Pause");
    assert_eq!(c.outcome, Outcome::Measured);
    assert!(c.detail.starts_with("ja, "), "{c:?}");
    assert!(c.detail.ends_with(" Statusmeldungen"), "{c:?}");
    assert_check(
        &test,
        PAUSE,
        "Verbindung",
        Outcome::Measured,
        "blieb bestehen",
    );
    let c = check(&test, PAUSE, "PW nach Pause");
    assert_eq!(c.outcome, Outcome::Passed, "{c:?}");
    assert_check(
        &test,
        PAUSE,
        "U/min in der Pause",
        Outcome::Measured,
        "0 (Stillstand)",
    );
}

/// A coasting flywheel (Ergoracer GT): rpm 76 falls by 2 per second and never hits 0.
fn coasting_run() -> (FakeErgo, FunctionTest) {
    let mut dev = FakeErgo::with_rider(Rider {
        coasts: true,
        ..Rider::ALL
    });
    dev.rpm = 76;
    let mut test = FunctionTest::new(false, false, Timing::REAL);
    dev.feed(&mut test, TestInput::Connected { id: "SD4S0441".into() });
    drive(&mut test, &mut dev, 600.0);
    (dev, test)
}

#[test]
fn coasting_flywheel_is_detected_by_falling_rpm() {
    let (dev, test) = coasting_run();
    assert!(dev.done);
    for label in ["Antwortet in der Pause", "Soll in der Pause", "Verbindung"] {
        assert_eq!(check(&test, PAUSE, label).outcome, Outcome::Measured, "{label}");
    }
    let c = check(&test, PAUSE, "U/min in der Pause");
    assert_eq!(c.outcome, Outcome::Measured);
    assert!(c.detail.starts_with("fiel von 76 auf "), "{c:?}");
    let c = check(&test, PAUSE, "PW nach Pause");
    assert_eq!(c.outcome, Outcome::Passed, "{c:?}");
    // Every status of the hold counts, none had rpm 0.
    let c = check(&test, PAUSE, "Antwortet in der Pause");
    assert!(c.detail.starts_with("ja, "), "{c:?}");
    assert!(dev.sent.contains(&90), "{:?}", dev.sent);
}

#[test]
fn pause_with_disconnect_records_reconnect_and_new_cm() {
    let mut dev = FakeErgo::with_rider(Rider {
        drops: true,
        ..Rider::ALL
    });
    let test = run(&mut dev);
    assert_check(
        &test,
        PAUSE,
        "Antwortet in der Pause",
        Outcome::Measured,
        "nein",
    );
    assert_check(
        &test,
        PAUSE,
        "Verbindung",
        Outcome::Measured,
        "abgerissen und wieder da, neues CM",
    );
    assert_eq!(
        check(&test, PAUSE, "PW nach Pause").outcome,
        Outcome::Passed
    );
}

#[test]
fn no_pause_is_not_checked() {
    let mut dev = FakeErgo::with_rider(Rider {
        presses: true,
        ..Rider::NONE
    });
    let test = run(&mut dev);
    for label in PAUSE_CHECKS {
        assert_check(
            &test,
            PAUSE,
            label,
            Outcome::NotChecked,
            "U/min fielen nicht",
        );
    }
}

const PAUSE_CHECKS: [&str; 5] = [
    "Antwortet in der Pause",
    "U/min in der Pause",
    "Soll in der Pause",
    "Verbindung",
    "PW nach Pause",
];

#[test]
fn no_resume_is_not_checked() {
    let mut dev = FakeErgo::with_rider(Rider {
        resumes: false,
        ..Rider::ALL
    });
    let test = run(&mut dev);
    assert_check(
        &test,
        PAUSE,
        "PW nach Pause",
        Outcome::NotChecked,
        "kein Status mit Trittfrequenz nach der Pause",
    );
    assert_check(
        &test,
        PAUSE,
        "Verbindung",
        Outcome::Measured,
        "blieb bestehen",
    );
}

#[test]
fn real_timing_pause_with_dropped_link_passes() {
    let mut dev = FakeErgo::with_rider(Rider {
        drops: true,
        ..Rider::ALL
    });
    let mut test = FunctionTest::new(false, false, Timing::REAL);
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive(&mut test, &mut dev, 600.0);
    assert!(dev.done);
    assert_check(
        &test,
        PAUSE,
        "Antwortet in der Pause",
        Outcome::Measured,
        "nein",
    );
    assert_check(
        &test,
        PAUSE,
        "Verbindung",
        Outcome::Measured,
        "abgerissen und wieder da, neues CM",
    );
    assert_eq!(
        check(&test, PAUSE, "PW nach Pause").outcome,
        Outcome::Passed
    );
    assert_check(
        &test,
        PAUSE,
        "Soll in der Pause",
        Outcome::Measured,
        "kein Status",
    );
    assert_eq!(
        test.report().unwrap().summary,
        "Alle bewerteten Prüfpunkte bestanden."
    );
}

#[test]
fn pause_target_is_measured() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let test = run(&mut dev);
    // The cockpit left 115 W (110 up, 120 set, 115 down); the short pause keeps it.
    assert_check(
        &test,
        PAUSE,
        "Soll in der Pause",
        Outcome::Measured,
        "115 W",
    );
}

#[test]
fn real_timing_pause_target_shows_the_range() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let mut test = FunctionTest::new(false, false, Timing::REAL);
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive(&mut test, &mut dev, 600.0);
    assert!(dev.done);
    // The session pauses itself after 3 s at rpm 0 and sets the minimum.
    assert_check(
        &test,
        PAUSE,
        "Soll in der Pause",
        Outcome::Measured,
        "25–115 W",
    );
}

#[test]
fn only_the_emitted_power_is_marked() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    run(&mut dev);
    let mut emitted = 0;
    for (power, marks) in &dev.outputs {
        let set: Vec<&String> = marks.iter().filter(|m| m.contains(": setze ")).collect();
        match power {
            Some(w) => {
                emitted += 1;
                assert_eq!(set.len(), 1, "{power:?} {marks:?}");
                assert!(set[0].ends_with(&format!(": setze {w} W")), "{marks:?}");
            }
            None => assert!(set.is_empty(), "{marks:?}"),
        }
    }
    assert!(emitted > 10, "{emitted}");
}

#[test]
fn pedalling_in_the_pause_is_marked() {
    let mut dev = FakeErgo::with_rider(Rider {
        pauses: true,
        resumes: true,
        ..Rider::NONE
    });
    let timing = Timing {
        pause_hold: Duration::from_secs(3),
        ..Timing::fast()
    };
    let mut test = FunctionTest::new(false, false, timing);
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    while !dev.done && !matches!(test.stage, Stage::Pause(Pause::Hold { .. })) {
        drive(&mut test, &mut dev, 0.1);
    }
    dev.rpm = 70;
    drive(&mut test, &mut dev, 60.0);
    assert!(dev.done);
    let c = check(&test, PAUSE, "Antwortet in der Pause");
    assert!(c.detail.starts_with("ja, "), "{c:?}");
    let marks: Vec<&String> = dev.outputs.iter().flat_map(|(_, m)| m).collect();
    let early = marks
        .iter()
        .filter(|m| **m == "Schritt 5: in der Pause wurde getreten")
        .count();
    assert_eq!(early, 1, "{marks:?}");
}

#[test]
fn silent_device_in_pause_is_not_checked_as_silence() {
    let mut dev = FakeErgo::new();
    let mut test = start(&mut dev);
    drive_to_step(&mut test, &mut dev, 5);
    // No statuses, but no `Disconnected` either.
    dev.silent = true;
    dev.rpm = 0;
    drive(&mut test, &mut dev, 60.0);
    assert!(dev.done);
    for label in PAUSE_CHECKS {
        assert_check(
            &test,
            PAUSE,
            label,
            Outcome::NotChecked,
            "kein Status vom Gerät",
        );
    }
}

const EXTRAS: &str = "Zusatz";
const KEY_LABELS: [&str; 4] = ["Taste HOCH", "Taste RUNTER", "Taste LINKS", "Taste RECHTS"];

fn run_extras(dev: &mut FakeErgo, keypad: bool) -> FunctionTest {
    let mut test = FunctionTest::new(true, keypad, Timing::fast());
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive(&mut test, dev, 60.0);
    assert!(dev.done, "not done");
    test
}

fn all_marks(dev: &FakeErgo) -> Vec<&String> {
    dev.outputs.iter().flat_map(|(_, m)| m).collect()
}

#[test]
fn extras_add_a_step() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let mut test = FunctionTest::new(true, true, Timing::fast());
    assert_eq!(test.view(Duration::ZERO).steps, 7);
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive_to_step(&mut test, &mut dev, 6);
    let v = test.view(Duration::from_millis(dev.now_ms));
    assert_eq!(
        (v.step, v.steps, v.title.as_str()),
        (6, 7, "Zusatzprüfungen")
    );
    drive(&mut test, &mut dev, 60.0);
    assert!(dev.done);
    assert_eq!(test.view(Duration::from_millis(dev.now_ms)).step, 7);
    let marks = all_marks(&dev);
    assert!(
        marks.iter().any(|m| *m == "Schritt 6: Zusatzprüfungen"),
        "{marks:?}"
    );
    assert!(marks.iter().any(|m| *m == "Schritt 7: Ende"), "{marks:?}");
    assert_eq!(
        test.report().unwrap().summary,
        "Alle bewerteten Prüfpunkte bestanden."
    );
}

#[test]
fn keys_all_pressed_pass() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let test = run_extras(&mut dev, true);
    for label in KEY_LABELS {
        assert_check(&test, EXTRAS, label, Outcome::Passed, "erkannt");
    }
    let marks = all_marks(&dev);
    assert!(
        marks
            .iter()
            .any(|m| *m == "Anweisung: Drücke die Taste RECHTS."),
        "{marks:?}"
    );
}

#[test]
fn no_key_at_all_is_not_checked() {
    let mut dev = FakeErgo::with_rider(Rider {
        keys: false,
        ..Rider::ALL
    });
    let test = run_extras(&mut dev, true);
    for label in KEY_LABELS {
        assert_check(
            &test,
            EXTRAS,
            label,
            Outcome::NotChecked,
            "keine Taste gedrückt",
        );
    }
}

#[test]
fn missing_key_fails() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    dev.skip_key = Some(Key::Left);
    let test = run_extras(&mut dev, true);
    assert_check(
        &test,
        EXTRAS,
        "Taste LINKS",
        Outcome::Failed,
        "nicht erkannt",
    );
    for label in ["Taste HOCH", "Taste RUNTER", "Taste RECHTS"] {
        assert_check(&test, EXTRAS, label, Outcome::Passed, "erkannt");
    }
}

#[test]
fn no_keypad_is_not_checked() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let test = run_extras(&mut dev, false);
    assert_check(
        &test,
        EXTRAS,
        "Tastenfeld",
        Outcome::NotChecked,
        "kein Tastenfeld verbunden",
    );
    let checks = &test.report().unwrap().checks;
    assert!(
        !checks.iter().any(|c| c.label.starts_with("Taste ")),
        "{checks:?}"
    );
    assert_eq!(
        check(&test, EXTRAS, "Recovery-Messung").outcome,
        Outcome::Measured
    );
}

#[test]
fn recovery_then_pw_works() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let mut test = FunctionTest::new(true, true, Timing::fast());
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive_to_step(&mut test, &mut dev, 6);
    let before = dev.sent.len();
    drive(&mut test, &mut dev, 60.0);
    assert!(dev.done);
    assert!(dev.sent[before..].contains(&100), "{:?}", dev.sent);
    assert_check(
        &test,
        EXTRAS,
        "Recovery-Messung",
        Outcome::Measured,
        "Ergebnis 106",
    );
    let c = check(&test, EXTRAS, "PW nach Recovery");
    assert_eq!(c.outcome, Outcome::Passed, "{c:?}");
    assert!(c.detail.starts_with("nach "), "{c:?}");
    assert!(c.detail.ends_with(", ohne neues CM"), "{c:?}");
}

#[test]
fn no_recovery_is_not_checked() {
    let mut dev = FakeErgo::with_rider(Rider {
        recovers: false,
        ..Rider::ALL
    });
    let test = run_extras(&mut dev, true);
    for label in ["Recovery-Messung", "PW nach Recovery"] {
        assert_check(
            &test,
            EXTRAS,
            label,
            Outcome::NotChecked,
            "Recovery-Taste nicht gedrückt",
        );
    }
}

fn abort(test: &mut FunctionTest, dev: &mut FakeErgo) -> TestOutput {
    let out = test.handle(TestInput::Abort, Duration::from_millis(dev.now_ms));
    dev.done |= out.done;
    out
}

#[test]
fn abort_mid_jump_sends_minimum_and_marks_aborted() {
    let mut dev = FakeErgo::new();
    let mut test = start(&mut dev);
    // Into the second jump (150 W).
    while !dev.done && !matches!(test.stage, Stage::Control(j) if j.index == 1) {
        drive(&mut test, &mut dev, 0.1);
    }
    let out = abort(&mut test, &mut dev);
    assert_eq!(out.power, Some(25));
    assert!(out.done);
    assert!(
        out.marks.iter().any(|m| m == "abgebrochen"),
        "{:?}",
        out.marks
    );
    let report = test.report().unwrap();
    assert!(report.aborted);
    assert!(
        report.summary.starts_with("Abgebrochen. "),
        "{}",
        report.summary
    );
    assert_eq!(
        check(&test, "Software steuert", "100 W").outcome,
        Outcome::Passed
    );
    assert_check(
        &test,
        "Software steuert",
        "150 W",
        Outcome::NotChecked,
        "abgebrochen",
    );
    assert!(
        !report
            .checks
            .iter()
            .any(|c| c.label == "80 W" || c.group == "Grenzen" || c.group == "Ende"),
        "{:?}",
        report.checks
    );
    // The session holds the minimum after the abort.
    assert!(test.into_session().unwrap().is_finished());
}

#[test]
fn abort_before_session_sends_raw_minimum() {
    let mut test = FunctionTest::new(false, false, Timing::fast());
    let out = test.handle(TestInput::Abort, Duration::from_millis(300));
    assert_eq!(out.power, Some(25));
    assert!(out.done);
    assert!(
        out.marks.iter().any(|m| m == "abgebrochen"),
        "{:?}",
        out.marks
    );
    let report = test.report().unwrap();
    assert!(report.aborted);
    assert_eq!(
        report.checks,
        vec![Check {
            group: "Verbinden".into(),
            label: "Gerät erreichbar".into(),
            outcome: Outcome::NotChecked,
            detail: "abgebrochen".into(),
        }]
    );
    assert!(test.into_session().is_none());
}

#[test]
fn abort_in_limits_still_sends_minimum() {
    let mut dev = FakeErgo::new();
    let mut test = start(&mut dev);
    while !dev.done && !matches!(test.stage, Stage::Limits(Limits::Value { index: 2, .. })) {
        drive(&mut test, &mut dev, 0.1);
    }
    let out = abort(&mut test, &mut dev);
    assert_eq!(out.power, Some(25));
    assert_check(
        &test,
        "Grenzen",
        "PW 27",
        Outcome::NotChecked,
        "abgebrochen",
    );
    assert_eq!(check(&test, "Grenzen", "PW 25").outcome, Outcome::Measured);
}

#[test]
fn abort_in_keys_keeps_finished_keys() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    // LINKS is not pressed, so its window stays open.
    dev.skip_key = Some(Key::Left);
    let mut test = FunctionTest::new(true, true, Timing::fast());
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    while !dev.done
        && test.view(Duration::from_millis(dev.now_ms)).instruction != "Drücke die Taste LINKS."
    {
        drive(&mut test, &mut dev, 0.1);
    }
    abort(&mut test, &mut dev);
    assert_check(&test, EXTRAS, "Taste HOCH", Outcome::Passed, "erkannt");
    assert_check(&test, EXTRAS, "Taste RUNTER", Outcome::Passed, "erkannt");
    assert_check(
        &test,
        EXTRAS,
        "Taste LINKS",
        Outcome::NotChecked,
        "abgebrochen",
    );
    let checks = &test.report().unwrap().checks;
    assert!(
        !checks
            .iter()
            .any(|c| c.label == "Taste RECHTS" || c.label.contains("Recovery")),
        "{checks:?}"
    );
}

#[test]
fn abort_after_the_end_does_nothing() {
    let mut dev = FakeErgo::new();
    let mut test = run(&mut dev);
    let out = abort(&mut test, &mut dev);
    assert_eq!(out.power, None);
    assert!(!out.marks.iter().any(|m| m == "abgebrochen"));
    assert!(!test.report().unwrap().aborted);
}

#[test]
fn real_timing_extras_pass() {
    let mut dev = FakeErgo::with_rider(Rider::ALL);
    let mut test = FunctionTest::new(true, true, Timing::REAL);
    dev.feed(&mut test, TestInput::Connected { id: "AX1S".into() });
    drive(&mut test, &mut dev, 900.0);
    assert!(dev.done);
    for label in KEY_LABELS {
        assert_check(&test, EXTRAS, label, Outcome::Passed, "erkannt");
    }
    assert_check(
        &test,
        EXTRAS,
        "Recovery-Messung",
        Outcome::Measured,
        "Ergebnis 106",
    );
    assert_eq!(
        check(&test, EXTRAS, "PW nach Recovery").outcome,
        Outcome::Passed
    );
    assert_eq!(
        test.report().unwrap().summary,
        "Alle bewerteten Prüfpunkte bestanden."
    );
}
