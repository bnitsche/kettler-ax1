//! Training session state machine: pure, no I/O. Turns device statuses and user
//! commands into power commands and per-second samples.

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;

use crate::drive::Drive;
use crate::program::{FlatSegment, target_at};
use crate::protocol::{DeviceLimits, Status};
use crate::route::Route;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Input {
    Connected,
    Disconnected,
    /// `at`: monotonic time since the session started.
    Status {
        status: Status,
        at: Duration,
    },
    /// Sent about once a second, so time-based rules also apply while the device is silent.
    Tick {
        at: Duration,
    },
    /// Watt programs and free rides only; ignored on a route.
    Adjust(i16),
    /// Route only: gears up (positive) or down; the next status applies it.
    Shift(i8),
    /// Route only: new difficulty in percent for this ride.
    Difficulty(u8),
    /// The server measures recovery with a chest strap: while `on`, the ride stays paused
    /// (pedalling, `Resume` and the automatic end do nothing). An active ride pauses.
    Hold {
        on: bool,
        at: Duration,
    },
    Pause,
    Resume,
    Stop,
}

#[derive(Debug, Default, PartialEq)]
pub struct Output {
    pub send_power: Option<u16>,
    pub sample: Option<Sample>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Sample {
    pub ride_secs: u32,
    pub status: Status,
    pub target_watts: u16,
    /// Wall clock (unix ms) when the sample was taken; set by the ride manager.
    pub at_unix_ms: Option<i64>,
    /// The chest strap's pulse in that second, if one counted; set by the ride manager.
    pub strap_pulse: Option<u16>,
    /// Route only: virtual position in m.
    pub route_m: Option<f64>,
    /// Route only: gear, 1-based.
    pub gear: Option<u8>,
}

impl Sample {
    /// The strap's pulse if above 0, else the cockpit's if above 0.
    pub fn effective_pulse(&self) -> Option<u16> {
        self.strap_pulse
            .filter(|&p| p > 0)
            .or((self.status.pulse > 0).then_some(self.status.pulse))
    }
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
pub enum Phase {
    Waiting,
    Active,
    Paused,
    AutoPaused,
    Finished,
}

#[derive(Serialize, Clone, Debug)]
pub struct SessionView {
    pub phase: Phase,
    pub connected: bool,
    pub ride_secs: u32,
    pub program_secs: Option<u32>,
    pub segment_index: Option<usize>,
    pub segment_label: Option<String>,
    pub segment_remaining_secs: Option<u32>,
    pub segment_progress: f32,
    pub target_watts: u16,
    pub overridden: bool,
    /// See `Input::Hold`.
    pub held: bool,
    pub last: Option<Status>,
    pub distance_m: f64,
    pub energy_kj: f64,
    pub route: Option<RouteView>,
}

#[derive(Debug, Clone, Copy)]
pub struct RouteSettings {
    pub difficulty_pct: u8,
    pub curve_max_deg: u16,
}

#[derive(Serialize, Clone, Debug)]
pub struct RouteView {
    pub length_m: f64,
    pub pos_m: f64,
    pub speed_kmh: f64,
    /// 1-based.
    pub gear: u8,
    pub gear_count: u8,
    pub front: u8,
    pub rear: u8,
    pub difficulty_pct: u8,
    pub curve_max_deg: u16,
    /// The route's real grade at `pos_m`, not scaled by the difficulty.
    pub grade_pct: f64,
    pub height_m: f64,
    /// Climbing of the route up to `pos_m`.
    pub gain_m: f64,
}

/// A ride along a route: power comes from the virtual bike instead of a program.
struct RouteRide {
    route: Arc<Route>,
    drive: Drive,
    curve_max_deg: u16,
    /// Clamped power from the last drive step.
    watts: u16,
}

impl RouteRide {
    fn view(&self) -> RouteView {
        let d = &self.drive;
        let gear = d.gears()[d.gear];
        RouteView {
            length_m: self.route.length_m(),
            pos_m: d.pos_m,
            speed_kmh: d.v_ms * 3.6,
            gear: d.gear as u8 + 1,
            gear_count: d.gears().len() as u8,
            front: gear.front,
            rear: gear.rear,
            difficulty_pct: d.difficulty_pct,
            curve_max_deg: self.curve_max_deg,
            grade_pct: self.route.grade_at(d.pos_m) * 100.0,
            height_m: self.route.height_at(d.pos_m),
            gain_m: self.route.gain_until(d.pos_m),
        }
    }
}

pub struct Session {
    segments: Option<Vec<FlatSegment>>,
    limits: DeviceLimits,
    phase: Phase,
    connected: bool,
    last: Option<Status>,
    last_at: Option<Duration>,
    /// Last sign of the device in `Active`; reset on resume, set by the next status or tick.
    heard_at: Option<Duration>,
    zero_rpm_since: Option<Duration>,
    auto_paused_since: Option<Duration>,
    active_secs: f64,
    ride_secs: u32,
    distance_m: f64,
    energy_kj: f64,
    segment: Option<usize>,
    override_watts: Option<u16>,
    overridden: bool,
    /// Effective target (override or program) last decided on and sent.
    desired: u16,
    /// Target shown; differs from `desired` only after accepting the device's value.
    target_watts: u16,
    link: Option<Link>,
    /// Set when a device value differing from the wanted one was accepted: `desired`
    /// (Active) or the minimum (other phases) is retried every `RETRY_AFTER` from this
    /// time while the mismatch persists.
    retry_since: Option<Duration>,
    held: bool,
    route: Option<RouteRide>,
}

/// Last power value sent to the device and whether `ST` has confirmed it.
#[derive(Debug, Clone, Copy)]
struct Link {
    watts: u16,
    confirmed: bool,
    unconfirmed: u8,
    resent: bool,
}

const FREE_RIDE_WATTS: i32 = 50;
const MAX_STEP: Duration = Duration::from_secs(2);
/// Zero rpm this long in `Active` pauses automatically (on a route only once the
/// virtual bike is below `STOPPED_KMH` as well).
const AUTO_PAUSE_AFTER: Duration = Duration::from_secs(3);
const STOPPED_KMH: f64 = 1.0;
/// No status at all this long in `Active` counts as a stop (the device reports twice a second).
const SILENCE_AFTER: Duration = Duration::from_secs(5);
/// Statuses without confirmation tolerated before resending, and again before accepting
/// (about 3 s at two statuses a second).
const CONFIRM_STATUSES: u8 = 6;
/// On a route: statuses in a row with a differing device target before resending.
const ROUTE_RESEND_AFTER: u8 = 2;
const RETRY_AFTER: Duration = Duration::from_secs(15);
/// A ride left in `AutoPaused`, or in `Waiting` since its start, this long is considered over.
const AUTO_FINISH_AFTER: Duration = Duration::from_secs(600);

impl Session {
    pub fn new(segments: Option<Vec<FlatSegment>>, limits: DeviceLimits) -> Self {
        let mut s = Self {
            segments,
            limits,
            phase: Phase::Waiting,
            connected: false,
            last: None,
            last_at: None,
            heard_at: None,
            zero_rpm_since: None,
            auto_paused_since: None,
            active_secs: 0.0,
            ride_secs: 0,
            distance_m: 0.0,
            energy_kj: 0.0,
            segment: None,
            override_watts: None,
            overridden: false,
            desired: limits.min,
            target_watts: limits.min,
            link: None,
            retry_since: None,
            held: false,
            route: None,
        };
        if let Some((segment, watts)) = s.program_target() {
            s.segment = segment;
            s.desired = watts;
            s.target_watts = watts;
        }
        s
    }

    /// A ride along `route` with virtual gears; starts at the minimum load.
    pub fn with_route(
        route: Arc<Route>,
        settings: RouteSettings,
        rider_kg: f64,
        limits: DeviceLimits,
    ) -> Self {
        let mut s = Self::new(None, limits);
        s.route = Some(RouteRide {
            route,
            drive: Drive::new(rider_kg, settings.difficulty_pct),
            curve_max_deg: settings.curve_max_deg,
            watts: limits.min,
        });
        s.desired = limits.min;
        s.target_watts = limits.min;
        s
    }

    pub fn handle(&mut self, input: Input) -> Output {
        if self.phase == Phase::Finished {
            return self.on_finished(input);
        }
        let send_power = match input {
            Input::Status { status, at } => return self.on_status(status, at),
            Input::Tick { at } => self.on_tick(at),
            Input::Connected => {
                self.connected = true;
                match self.phase {
                    Phase::Active => Some(self.send_target()),
                    Phase::Paused | Phase::AutoPaused => Some(self.send(self.limits.min)),
                    Phase::Waiting | Phase::Finished => None,
                }
            }
            Input::Disconnected => {
                self.connected = false;
                None
            }
            Input::Shift(delta) => {
                if let Some(r) = self.route.as_mut() {
                    r.drive.shift(delta);
                }
                None
            }
            Input::Difficulty(pct) => {
                if let Some(r) = self.route.as_mut() {
                    r.drive.set_difficulty(pct);
                }
                None
            }
            Input::Adjust(delta) if self.phase == Phase::Active && self.route.is_none() => {
                let watts = i32::from(self.target_watts) + i32::from(delta);
                self.override_watts = Some(self.limits.clamp(watts));
                self.overridden = true;
                Some(self.send_target())
            }
            Input::Hold { on, at } => {
                self.held = on;
                (on && self.phase == Phase::Active).then(|| self.halt_pause(at))
            }
            Input::Pause if matches!(self.phase, Phase::Active | Phase::AutoPaused) => {
                self.phase = Phase::Paused;
                self.auto_paused_since = None;
                self.halt();
                Some(self.send(self.limits.min))
            }
            Input::Resume if self.phase == Phase::Paused && !self.held => {
                self.phase = Phase::Active;
                self.zero_rpm_since = None;
                self.heard_at = None;
                if let Some(status) = self.last {
                    self.route_step(status, 0.0);
                }
                Some(self.send_target())
            }
            Input::Stop => Some(self.finish()),
            Input::Adjust(_) | Input::Pause | Input::Resume => None,
        };
        Output {
            send_power,
            sample: None,
        }
    }

    pub fn view(&self) -> SessionView {
        let segment = self.segments.as_deref().and_then(|segs| {
            let (idx, _) = target_at(segs, self.ride_secs)?;
            Some((idx, &segs[idx]))
        });
        let (segment_index, segment_label, segment_remaining_secs, segment_progress) = match segment
        {
            Some((idx, seg)) => {
                let into = self.ride_secs - seg.start_secs;
                (
                    Some(idx),
                    Some(seg.label.clone()),
                    Some(seg.duration_secs - into),
                    into as f32 / seg.duration_secs as f32,
                )
            }
            None => (None, None, None, 0.0),
        };
        SessionView {
            phase: self.phase,
            connected: self.connected,
            ride_secs: self.ride_secs,
            program_secs: self.segments.as_deref().map(|segs| {
                segs.last()
                    .map_or(0, |s| s.start_secs.saturating_add(s.duration_secs))
            }),
            segment_index,
            segment_label,
            segment_remaining_secs,
            segment_progress,
            target_watts: self.target_watts,
            overridden: self.overridden,
            held: self.held,
            last: self.last,
            distance_m: self.distance_m,
            energy_kj: self.energy_kj,
            route: self.route.as_ref().map(RouteRide::view),
        }
    }

    pub fn phase(&self) -> Phase {
        self.phase
    }

    pub fn is_finished(&self) -> bool {
        self.phase == Phase::Finished
    }

    /// The effective target last decided on and sent (override or program); differs
    /// from `view().target_watts` only after the device's value was accepted.
    pub fn desired_watts(&self) -> u16 {
        self.desired
    }

    /// The device has confirmed the minimum load as the last value sent.
    pub fn min_confirmed(&self) -> bool {
        self.link
            .is_some_and(|l| l.confirmed && l.watts == self.limits.min)
    }

    /// After the end only the minimum load is kept up: confirmed, resent, and resent
    /// on reconnect.
    fn on_finished(&mut self, input: Input) -> Output {
        let send_power = match input {
            Input::Status { status, at } => {
                self.last = Some(self.shown(status));
                self.last_at = Some(at);
                if status.recovery {
                    return Output::default();
                }
                let resend = self.check_link(status, at);
                self.retry_due(status.target_watts, at).or(resend)
            }
            Input::Connected => {
                self.connected = true;
                Some(self.send(self.limits.min))
            }
            Input::Disconnected => {
                self.connected = false;
                None
            }
            _ => None,
        };
        Output {
            send_power,
            sample: None,
        }
    }

    /// Time-based rules without a status: silence in `Active` counts as a stop, and
    /// `Waiting` and `AutoPaused` end after `AUTO_FINISH_AFTER`.
    fn on_tick(&mut self, at: Duration) -> Option<u16> {
        match self.phase {
            Phase::Waiting if at >= AUTO_FINISH_AFTER => Some(self.finish()),
            Phase::Active => {
                let heard = *self.heard_at.get_or_insert(at);
                (at.saturating_sub(heard) > SILENCE_AFTER).then(|| self.halt_pause(at))
            }
            Phase::AutoPaused if !self.held && self.auto_finish_due(at) => Some(self.finish()),
            _ => None,
        }
    }

    fn auto_finish_due(&self, at: Duration) -> bool {
        at.saturating_sub(self.auto_paused_since.unwrap_or(at)) >= AUTO_FINISH_AFTER
    }

    fn auto_pause(&mut self, at: Duration) -> u16 {
        self.phase = Phase::AutoPaused;
        self.auto_paused_since = Some(at);
        self.send(self.limits.min)
    }

    /// An automatic pause not caused by the virtual bike stopping: it continues from
    /// standstill.
    fn halt_pause(&mut self, at: Duration) -> u16 {
        self.halt();
        self.auto_pause(at)
    }

    /// Stops the virtual bike, so a route continues from standstill after a pause.
    fn halt(&mut self) {
        if let Some(r) = self.route.as_mut() {
            r.drive.v_ms = 0.0;
            self.last = self.last.map(|s| self.shown(s));
        }
    }

    fn on_status(&mut self, status: Status, at: Duration) -> Output {
        self.last = Some(self.shown(status));
        self.heard_at = Some(at);
        // The last status time is tracked in every phase, so no `dt` jump after a pause.
        let prev_at = self.last_at.replace(at);
        let mut out = Output::default();

        // The cockpit measures recovery: its values are no ride data and its target is
        // left alone. A running ride pauses; pedalling afterwards continues it.
        if status.recovery {
            if self.phase == Phase::Active {
                self.phase = Phase::AutoPaused;
                self.auto_paused_since = Some(at);
                self.zero_rpm_since = None;
                self.halt();
            }
            return out;
        }

        match self.phase {
            Phase::Waiting => {
                if status.rpm > 0 && !self.held {
                    self.phase = Phase::Active;
                    self.route_step(status, 0.0);
                    out.send_power = self.update_target(true);
                } else if at >= AUTO_FINISH_AFTER {
                    out.send_power = Some(self.finish());
                }
                return out;
            }
            Phase::Paused => {
                let resend = self.check_link(status, at);
                out.send_power = self.retry_due(status.target_watts, at).or(resend);
                return out;
            }
            Phase::AutoPaused => {
                let resend = self.check_link(status, at);
                out.send_power = self.retry_due(status.target_watts, at).or(resend);
                if self.held {
                    // Pedalling and the automatic end wait for the strap measurement.
                } else if status.rpm > 0 {
                    self.phase = Phase::Active;
                    self.zero_rpm_since = None;
                    self.auto_paused_since = None;
                    self.route_step(status, 0.0);
                    out.send_power = Some(self.send_target());
                } else if self.auto_finish_due(at) {
                    out.send_power = Some(self.finish());
                }
                return out;
            }
            Phase::Active | Phase::Finished => {}
        }
        if self.route.is_some() {
            return self.on_route_status(status, at, prev_at);
        }

        out.send_power = self.check_link(status, at);
        if let Some(w) = self.retry_due(status.target_watts, at) {
            out.send_power = Some(w);
        }

        if status.rpm == 0 {
            let since = *self.zero_rpm_since.get_or_insert(at);
            if at.saturating_sub(since) >= AUTO_PAUSE_AFTER {
                out.send_power = Some(self.auto_pause(at));
                return out;
            }
        } else {
            self.zero_rpm_since = None;
        }

        let dt = prev_at
            .map_or(Duration::ZERO, |p| at.saturating_sub(p).min(MAX_STEP))
            .as_secs_f64();
        self.active_secs += dt;
        // km/h × 10 → m/s
        self.distance_m += f64::from(status.speed_x10) / 36.0 * dt;
        self.energy_kj += f64::from(status.actual_watts) * dt / 1000.0;
        // At most one second per status, the rest carries over: with jittery 1 s
        // statuses no second is skipped and each gets its sample.
        let new_second = self.active_secs >= f64::from(self.ride_secs) + 1.0;
        if new_second {
            self.ride_secs += 1;
        }

        if let Some(w) = self.update_target(false) {
            out.send_power = Some(w);
        }
        if new_second {
            out.sample = Some(Sample {
                ride_secs: self.ride_secs,
                status,
                target_watts: self.target_watts,
                at_unix_ms: None,
                strap_pulse: None,
                route_m: None,
                gear: None,
            });
        }
        out
    }

    /// A status in `Active` on a route: the virtual bike sets the power. The device's
    /// target is overwritten rather than taken as an override, and the ride pauses
    /// only once the bike has stopped too.
    fn on_route_status(
        &mut self,
        status: Status,
        at: Duration,
        prev_at: Option<Duration>,
    ) -> Output {
        let mut out = Output {
            send_power: self.route_link(status.target_watts),
            sample: None,
        };
        let rolling = self
            .route
            .as_ref()
            .is_some_and(|r| r.drive.v_ms * 3.6 >= STOPPED_KMH);
        if status.rpm == 0 && !rolling {
            let since = *self.zero_rpm_since.get_or_insert(at);
            if at.saturating_sub(since) >= AUTO_PAUSE_AFTER {
                out.send_power = Some(self.auto_pause(at));
                return out;
            }
        } else {
            self.zero_rpm_since = None;
        }

        let dt = prev_at
            .map_or(Duration::ZERO, |p| at.saturating_sub(p).min(MAX_STEP))
            .as_secs_f64();
        self.active_secs += dt;
        self.route_step(status, dt);
        let Some(r) = self.route.as_ref() else {
            return out;
        };
        let (pos_m, gear, finished) = (r.drive.pos_m, r.drive.gear, r.drive.finished(&r.route));
        self.distance_m = pos_m;
        self.energy_kj += f64::from(status.actual_watts) * dt / 1000.0;
        let new_second = self.active_secs >= f64::from(self.ride_secs) + 1.0;
        if new_second {
            self.ride_secs += 1;
        }

        if self.effective() != self.desired {
            out.send_power = Some(self.send_target());
        }
        if new_second {
            out.sample = Some(Sample {
                ride_secs: self.ride_secs,
                status: self.shown(status),
                target_watts: self.target_watts,
                at_unix_ms: None,
                strap_pulse: None,
                route_m: Some(pos_m),
                gear: Some(gear as u8 + 1),
            });
        }
        if finished {
            out.send_power = Some(self.finish());
        }
        out
    }

    /// Advances the virtual bike by `dt` s and keeps its clamped power as the target
    /// to send; the shown status gets the virtual speed. No-op without a route.
    fn route_step(&mut self, status: Status, dt: f64) {
        let Some(r) = self.route.as_mut() else { return };
        let watts = r.drive.step(&r.route, status.rpm, dt);
        r.watts = self.limits.clamp(watts.round() as i32);
        self.last = Some(self.shown(status));
    }

    /// `status` with the virtual speed on a route, else unchanged.
    fn shown(&self, status: Status) -> Status {
        match &self.route {
            Some(r) => Status {
                speed_x10: (r.drive.v_ms * 36.0).round() as u16,
                ..status
            },
            None => status,
        }
    }

    /// On a route the device's target only needs to match what was sent: after
    /// `ROUTE_RESEND_AFTER` differing statuses in a row it is sent again.
    fn route_link(&mut self, device: u16) -> Option<u16> {
        let link = self.link.as_mut()?;
        if device == link.watts {
            link.confirmed = true;
            link.unconfirmed = 0;
            return None;
        }
        link.unconfirmed += 1;
        if link.unconfirmed < ROUTE_RESEND_AFTER {
            return None;
        }
        let watts = link.watts;
        Some(self.send(watts))
    }

    /// Follows the program at `ride_secs`: clears the override on a segment change and
    /// sends when the effective target changed (always with `force`). Finishes past the end.
    fn update_target(&mut self, force: bool) -> Option<u16> {
        let Some((segment, _)) = self.program_target() else {
            return Some(self.finish());
        };
        if segment != self.segment {
            self.segment = segment;
            self.override_watts = None;
            self.overridden = false;
        }
        (force || self.effective() != self.desired).then(|| self.send_target())
    }

    /// Clamped program target and segment index at `ride_secs`; `None` past the end.
    fn program_target(&self) -> Option<(Option<usize>, u16)> {
        if let Some(r) = &self.route {
            return Some((None, r.watts));
        }
        match self.segments.as_deref() {
            None => Some((None, self.limits.clamp(FREE_RIDE_WATTS))),
            Some(segs) => target_at(segs, self.ride_secs)
                .map(|(idx, w)| (Some(idx), self.limits.clamp(i32::from(w)))),
        }
    }

    fn effective(&self) -> u16 {
        self.override_watts
            .or_else(|| self.program_target().map(|(_, w)| w))
            .unwrap_or(self.limits.min)
    }

    fn send_target(&mut self) -> u16 {
        let w = self.effective();
        self.desired = w;
        self.target_watts = w;
        self.send(w)
    }

    fn send(&mut self, watts: u16) -> u16 {
        self.link = Some(Link {
            watts,
            confirmed: false,
            unconfirmed: 0,
            resent: false,
        });
        self.retry_since = None;
        watts
    }

    fn finish(&mut self) -> u16 {
        self.phase = Phase::Finished;
        self.halt();
        self.send(self.limits.min)
    }

    /// After an accepted mismatch, resends the wanted value (`desired` while active,
    /// otherwise the minimum) every `RETRY_AFTER` until the device reports it.
    fn retry_due(&mut self, device: u16, at: Duration) -> Option<u16> {
        let since = self.retry_since?;
        let active = self.phase == Phase::Active;
        let settled = if active {
            self.target_watts == self.desired
        } else {
            device == self.limits.min
        };
        if settled {
            self.retry_since = None;
            return None;
        }
        if at.saturating_sub(since) < RETRY_AFTER {
            return None;
        }
        Some(if active {
            self.send_target()
        } else {
            self.send(self.limits.min)
        })
    }

    /// Compares the device's target with what we sent: confirms, resends once, then
    /// accepts the device's value. While active, a change after confirmation is a
    /// cockpit override.
    fn check_link(&mut self, status: Status, at: Duration) -> Option<u16> {
        let active = self.phase == Phase::Active;
        let device = status.target_watts;
        let link = self.link.as_mut()?;
        if link.confirmed {
            if device != link.watts && active {
                link.watts = device;
                self.override_watts = Some(device);
                self.overridden = true;
                self.desired = device;
                self.target_watts = device;
            }
            return None;
        }
        if device == link.watts {
            link.confirmed = true;
            return None;
        }
        link.unconfirmed += 1;
        if link.unconfirmed <= CONFIRM_STATUSES {
            return None;
        }
        if !link.resent {
            link.resent = true;
            link.unconfirmed = 0;
            return Some(link.watts);
        }
        let wanted = link.watts;
        link.watts = device;
        link.confirmed = true;
        if active {
            self.target_watts = device;
            if device != self.desired {
                self.retry_since = Some(at);
            }
        } else if device != wanted {
            self.retry_since = Some(at);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::program::fixtures::intervals;
    use crate::route::Route;
    use std::sync::Arc;

    fn st(rpm: u16, target: u16, actual: u16) -> Status {
        Status {
            pulse: 0,
            rpm,
            speed_x10: rpm * 35 / 10,
            distance: 0,
            target_watts: target,
            energy: 0,
            elapsed_secs: 0,
            actual_watts: actual,
            recovery: false,
        }
    }

    fn status(at_secs: u64, target: u16, actual: u16, rpm: u16) -> Input {
        Input::Status {
            status: st(rpm, target, actual),
            at: Duration::from_secs(at_secs),
        }
    }

    fn program() -> Session {
        Session::new(Some(intervals().expand()), DeviceLimits::default())
    }

    /// A status from a device that has taken over the last value we sent.
    fn echo(s: &mut Session, at_secs: u64, rpm: u16) -> Output {
        let w = s.link.map_or(25, |l| l.watts);
        s.handle(status(at_secs, w, w, rpm))
    }

    /// Starts pedalling at `at` 0.
    fn start(s: &mut Session) -> Output {
        echo(s, 0, 60)
    }

    /// Rides with an echoing device; returns every `(at, send_power)`.
    fn ride(s: &mut Session, ats: std::ops::RangeInclusive<u64>) -> Vec<(u64, u16)> {
        ats.filter_map(|at| echo(s, at, 60).send_power.map(|w| (at, w)))
            .collect()
    }

    #[test]
    fn waits_until_pedalling_then_sends_first_target() {
        let mut s = program();
        assert_eq!(s.handle(status(0, 25, 0, 0)).send_power, None);
        assert_eq!(s.view().phase, Phase::Waiting);
        assert_eq!(s.handle(status(1, 25, 0, 60)).send_power, Some(60));
        assert_eq!(s.view().phase, Phase::Active);
    }

    #[test]
    fn waiting_view_shows_first_target_and_last_status() {
        let mut s = program();
        let v = s.view();
        assert_eq!(v.phase, Phase::Waiting);
        assert_eq!(v.ride_secs, 0);
        assert_eq!(v.target_watts, 60);
        assert_eq!(v.segment_index, Some(0));
        assert_eq!(v.last, None);
        let out = s.handle(status(0, 25, 0, 0));
        assert_eq!(out, Output::default());
        assert_eq!(s.view().last, Some(st(0, 25, 0)));
        assert_eq!(s.handle(Input::Adjust(10)).send_power, None);
        assert_eq!(s.handle(Input::Pause).send_power, None);
        assert_eq!(s.handle(Input::Connected).send_power, None);
        assert_eq!(s.view().phase, Phase::Waiting);
    }

    #[test]
    fn one_sample_per_active_second_and_ride_time_from_server() {
        let mut s = program();
        assert_eq!(start(&mut s).sample, None);
        for at in 1..=10 {
            let sample = echo(&mut s, at, 60).sample.expect("sample");
            assert_eq!(sample.ride_secs, at as u32);
            assert_eq!(sample.target_watts, 60);
        }
        assert_eq!(s.view().ride_secs, 10);
    }

    #[test]
    fn half_second_statuses_give_one_sample_per_second() {
        let mut s = program();
        start(&mut s);
        let mut samples = Vec::new();
        for i in 1..=6u64 {
            let input = Input::Status {
                status: st(60, 60, 60),
                at: Duration::from_millis(i * 500),
            };
            if let Some(sample) = s.handle(input).sample {
                samples.push(sample.ride_secs);
            }
        }
        assert_eq!(samples, vec![1, 2, 3]);
        assert_eq!(s.view().ride_secs, 3);
    }

    #[test]
    fn time_step_is_capped_at_two_seconds() {
        let mut s = program();
        start(&mut s);
        echo(&mut s, 1, 60);
        // 1 s + 2 s (capped): at most one second per status, the rest carries over.
        assert_eq!(echo(&mut s, 11, 60).sample.map(|x| x.ride_secs), Some(2));
        assert_eq!(echo(&mut s, 11, 60).sample.map(|x| x.ride_secs), Some(3));
        assert_eq!(echo(&mut s, 11, 60).sample, None);
        assert_eq!(s.view().ride_secs, 3);
    }

    #[test]
    fn jitter_keeps_one_sample_per_second() {
        let mut s = program();
        start(&mut s);
        let mut samples = Vec::new();
        let mut feed = |s: &mut Session, ms: u64| {
            let input = Input::Status {
                status: st(60, 60, 60),
                at: Duration::from_millis(ms),
            };
            if let Some(sample) = s.handle(input).sample {
                samples.push(sample.ride_secs);
            }
        };
        // 1.99 s has not reached second 2 yet; 3.01 s reaches 2 (not 3), and so on.
        for ms in [1000, 1990, 3010, 3980, 5020] {
            feed(&mut s, ms);
        }
        assert_eq!(s.view().ride_secs, 4);
        feed(&mut s, 6010);
        assert_eq!(samples, vec![1, 2, 3, 4, 5]);
        assert_eq!(s.view().ride_secs, 5);
    }

    #[test]
    fn free_ride_starts_at_50() {
        let mut s = Session::new(None, DeviceLimits::default());
        assert_eq!(s.view().target_watts, 50);
        assert_eq!(s.handle(status(0, 25, 0, 60)).send_power, Some(50));
        ride(&mut s, 1..=30);
        let v = s.view();
        assert_eq!(v.program_secs, None);
        assert_eq!(v.segment_index, None);
        assert_eq!(v.segment_label, None);
        assert_eq!(v.segment_remaining_secs, None);
        assert_eq!(v.segment_progress, 0.0);
        assert_eq!(v.target_watts, 50);
        assert_eq!(s.handle(Input::Adjust(10)).send_power, Some(60));
        assert!(s.view().overridden);
    }

    #[test]
    fn view_shows_segment_position() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=650);
        let v = s.view();
        assert_eq!(v.program_secs, Some(2100));
        assert_eq!(v.segment_index, Some(1));
        assert_eq!(v.segment_label.as_deref(), Some("Intervall 1/5"));
        assert_eq!(v.segment_remaining_secs, Some(70));
        assert!((v.segment_progress - 50.0 / 120.0).abs() < 1e-6);
        assert_eq!(v.target_watts, 150);
        assert!(!v.overridden);
    }

    #[test]
    fn program_ramp_is_clamped_to_device_steps() {
        let mut s = program();
        start(&mut s);
        let sends = ride(&mut s, 1..=100);
        // 60 + 40 * t / 600, rounded to 5 W: 65 from t = 38 (62.53 → 63 → 65).
        assert_eq!(sends, vec![(38, 65)]);
    }

    #[test]
    fn segment_change_sends_new_target_and_clears_override() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=590);
        assert_eq!(s.view().target_watts, 100);
        assert_eq!(s.handle(Input::Adjust(10)).send_power, Some(110));
        assert!(s.view().overridden);
        assert_eq!(s.view().target_watts, 110);
        assert_eq!(ride(&mut s, 591..=599), vec![]);
        assert_eq!(s.view().target_watts, 110);
        assert_eq!(echo(&mut s, 600, 60).send_power, Some(150));
        let v = s.view();
        assert!(!v.overridden);
        assert_eq!(v.target_watts, 150);
        assert_eq!(v.segment_index, Some(1));
    }

    #[test]
    fn adjust_changes_target_by_given_delta_rounded() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=600);
        assert_eq!(s.view().target_watts, 150);
        assert_eq!(s.handle(Input::Adjust(10)).send_power, Some(160));
        assert_eq!(s.handle(Input::Adjust(-10)).send_power, Some(150));
        assert_eq!(s.handle(Input::Adjust(3)).send_power, Some(155));
        assert_eq!(s.handle(Input::Adjust(-500)).send_power, Some(25));
        assert_eq!(s.handle(Input::Adjust(1000)).send_power, Some(400));
        assert_eq!(s.view().target_watts, 400);
        assert!(s.view().overridden);
    }

    #[test]
    fn cockpit_change_becomes_override_without_sending() {
        let mut s = program();
        start(&mut s);
        assert_eq!(ride(&mut s, 1..=720).last(), Some(&(720, 80)));
        assert_eq!(s.handle(status(721, 80, 80, 60)).send_power, None);
        assert_eq!(s.handle(status(722, 100, 90, 60)).send_power, None);
        let v = s.view();
        assert_eq!(v.target_watts, 100);
        assert!(v.overridden);
        for at in 723..=839 {
            assert_eq!(s.handle(status(at, 100, 100, 60)).send_power, None);
        }
        assert_eq!(s.handle(status(840, 100, 100, 60)).send_power, Some(150));
        assert!(!s.view().overridden);
        assert_eq!(s.view().target_watts, 150);
    }

    #[test]
    fn cockpit_change_is_ignored_while_paused() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(s.handle(Input::Pause).send_power, Some(25));
        assert_eq!(s.handle(status(6, 25, 25, 60)).send_power, None);
        assert_eq!(s.handle(status(7, 40, 25, 60)).send_power, None);
        assert!(!s.view().overridden);
        assert_eq!(s.view().target_watts, 60);
        assert_eq!(s.handle(Input::Resume).send_power, Some(60));
        assert!(!s.view().overridden);
    }

    #[test]
    fn unconfirmed_target_resent_once_then_accepted() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=337);
        assert_eq!(s.view().target_watts, 80);
        // 60 + 40 * 338 / 600 = 82.53 → 83 → 85
        assert_eq!(s.handle(status(338, 80, 80, 60)).send_power, Some(85));
        for at in 339..=344 {
            assert_eq!(s.handle(status(at, 80, 80, 60)).send_power, None);
        }
        assert_eq!(s.handle(status(345, 80, 80, 60)).send_power, Some(85));
        for at in 346..=351 {
            assert_eq!(s.handle(status(at, 80, 80, 60)).send_power, None);
            assert_eq!(s.view().target_watts, 85);
        }
        // The 7th status after the resend: the device's value is accepted.
        assert_eq!(s.handle(status(352, 80, 80, 60)).send_power, None);
        assert_eq!(s.view().target_watts, 80);
        for at in 353..=366 {
            assert_eq!(s.handle(status(at, 80, 80, 60)).send_power, None, "at {at}");
        }
        let v = s.view();
        assert_eq!(v.target_watts, 80);
        assert!(!v.overridden);
        for at in 367..=412 {
            s.handle(status(at, 80, 80, 60));
        }
        // The ramp goes on: 87.53 → 88 → 90.
        assert_eq!(s.handle(status(413, 80, 80, 60)).send_power, Some(90));
        assert_eq!(s.view().target_watts, 90);
    }

    #[test]
    fn accepted_mismatch_retries_desired_every_15s() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=337);
        assert_eq!(s.handle(status(338, 80, 80, 60)).send_power, Some(85));
        for at in 339..=351 {
            s.handle(status(at, 80, 80, 60));
        }
        // Accepted at 352, retried 15 s later.
        assert_eq!(s.handle(status(352, 80, 80, 60)).send_power, None);
        for at in 353..=366 {
            assert_eq!(s.handle(status(at, 80, 80, 60)).send_power, None, "at {at}");
        }
        assert_eq!(s.handle(status(367, 80, 80, 60)).send_power, Some(85));
        assert_eq!(s.view().target_watts, 85);
        // Same cycle again: resend at 374, accept at 381, retry at 396.
        for at in 368..=395 {
            let expected = if at == 374 { Some(85) } else { None };
            assert_eq!(
                s.handle(status(at, 80, 80, 60)).send_power,
                expected,
                "at {at}"
            );
        }
        assert_eq!(s.view().target_watts, 80);
        assert_eq!(s.handle(status(396, 80, 80, 60)).send_power, Some(85));
        // The device takes it: no more retries.
        for at in 397..=412 {
            assert_eq!(s.handle(status(at, 85, 85, 60)).send_power, None, "at {at}");
        }
        assert_eq!(s.view().target_watts, 85);
        assert!(!s.view().overridden);
    }

    #[test]
    fn auto_pause_after_three_seconds_without_rpm() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=9);
        for at in 10..=12 {
            let out = echo(&mut s, at, 0);
            assert_eq!(out.send_power, None);
            assert_eq!(s.view().phase, Phase::Active);
        }
        let out = echo(&mut s, 13, 0);
        assert_eq!(out.send_power, Some(25));
        assert_eq!(out.sample, None);
        assert_eq!(s.view().phase, Phase::AutoPaused);
        assert_eq!(s.view().ride_secs, 12);
        for at in 14..=15 {
            assert_eq!(echo(&mut s, at, 0), Output::default());
        }
        assert_eq!(s.view().ride_secs, 12);
        let out = echo(&mut s, 16, 60);
        assert_eq!(out.send_power, Some(60));
        assert_eq!(out.sample, None);
        assert_eq!(s.view().phase, Phase::Active);
        assert_eq!(echo(&mut s, 17, 60).sample.map(|x| x.ride_secs), Some(13));
    }

    fn recovery(at_secs: u64, target: u16, rpm: u16, remaining: u32) -> Input {
        Input::Status {
            status: Status {
                recovery: true,
                elapsed_secs: remaining,
                pulse: 106,
                ..st(rpm, target, 0)
            },
            at: Duration::from_secs(at_secs),
        }
    }

    #[test]
    fn recovery_pauses_ride_without_samples_or_commands() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=9);
        let target = s.view().target_watts;
        // The cockpit still reports rpm for a moment after the button press.
        for at in 10..=80 {
            let out = s.handle(recovery(
                at,
                target,
                if at < 14 { 40 } else { 0 },
                70 - at.min(70) as u32,
            ));
            assert_eq!(out, Output::default(), "at {at}");
            assert_eq!(s.view().phase, Phase::AutoPaused);
        }
        assert_eq!(s.view().ride_secs, 9);
        assert!(s.view().last.is_some_and(|l| l.recovery));
        let out = s.handle(status(81, target, 0, 60));
        assert_eq!(out.send_power, Some(target));
        assert_eq!(s.view().phase, Phase::Active);
        assert_eq!(echo(&mut s, 82, 60).sample.map(|x| x.ride_secs), Some(10));
    }

    fn hold(s: &mut Session, on: bool, at_secs: u64) -> Output {
        s.handle(Input::Hold {
            on,
            at: Duration::from_secs(at_secs),
        })
    }

    #[test]
    fn hold_pauses_active_ride_with_min_load() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(hold(&mut s, true, 6).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::AutoPaused);
        assert!(s.view().held);
    }

    #[test]
    fn pedalling_does_not_resume_while_held() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        hold(&mut s, true, 6);
        for at in 7..=16 {
            assert_eq!(echo(&mut s, at, 60).sample, None, "at {at}");
            assert_eq!(s.view().phase, Phase::AutoPaused);
        }
        assert_eq!(hold(&mut s, false, 17), Output::default());
        assert!(!s.view().held);
        assert_eq!(s.view().phase, Phase::AutoPaused);
        echo(&mut s, 18, 60);
        assert_eq!(s.view().phase, Phase::Active);
    }

    #[test]
    fn resume_ignored_while_held() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        hold(&mut s, true, 6);
        assert_eq!(s.handle(Input::Pause).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::Paused);
        assert_eq!(s.handle(Input::Resume).send_power, None);
        assert_eq!(s.view().phase, Phase::Paused);
        hold(&mut s, false, 20);
        assert_eq!(s.view().phase, Phase::Paused);
        assert!(s.handle(Input::Resume).send_power.is_some());
        assert_eq!(s.view().phase, Phase::Active);
    }

    #[test]
    fn stop_while_held_finishes() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        hold(&mut s, true, 6);
        assert_eq!(s.handle(Input::Stop).send_power, Some(25));
        assert!(s.is_finished());
    }

    #[test]
    fn no_auto_finish_while_held() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        hold(&mut s, true, 6);
        let late = 6 + AUTO_FINISH_AFTER.as_secs() + 30;
        s.handle(Input::Tick {
            at: Duration::from_secs(late),
        });
        echo(&mut s, late + 1, 0);
        assert_eq!(s.view().phase, Phase::AutoPaused);
    }

    #[test]
    fn held_waiting_does_not_start() {
        let mut s = program();
        hold(&mut s, true, 0);
        echo(&mut s, 1, 60);
        assert_eq!(s.view().phase, Phase::Waiting);
    }

    #[test]
    fn recovery_keeps_manual_pause_and_waiting() {
        let mut s = program();
        assert_eq!(s.handle(recovery(0, 25, 50, 59)), Output::default());
        assert_eq!(s.view().phase, Phase::Waiting);
        start(&mut s);
        ride(&mut s, 1..=5);
        s.handle(Input::Pause);
        for at in 6..=30 {
            assert_eq!(s.handle(recovery(at, 60, 0, 0)), Output::default());
        }
        assert_eq!(s.view().phase, Phase::Paused);
    }

    #[test]
    fn recovery_after_finish_sends_nothing() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(s.handle(Input::Stop).send_power, Some(25));
        // The device still reports the old target during the measurement.
        for at in 6..=40 {
            assert_eq!(s.handle(recovery(at, 60, 0, 30)), Output::default());
        }
        for at in 41..=46 {
            assert_eq!(s.handle(status(at, 60, 0, 0)).send_power, None);
        }
        assert_eq!(s.handle(status(47, 60, 0, 0)).send_power, Some(25));
    }

    #[test]
    fn short_stop_does_not_auto_pause() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=9);
        echo(&mut s, 10, 0);
        echo(&mut s, 12, 0);
        echo(&mut s, 13, 60);
        echo(&mut s, 14, 0);
        assert_eq!(echo(&mut s, 16, 0).send_power, None);
        assert_eq!(s.view().phase, Phase::Active);
    }

    #[test]
    fn manual_pause_drops_load_and_freezes_time() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(s.handle(Input::Pause).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::Paused);
        for at in 6..=20 {
            assert_eq!(echo(&mut s, at, 60), Output::default());
        }
        assert_eq!(s.view().ride_secs, 5);
        assert_eq!(s.view().last, Some(st(60, 25, 25)));
        assert_eq!(s.handle(Input::Pause).send_power, None);
        assert_eq!(s.handle(Input::Adjust(10)).send_power, None);
        assert_eq!(s.handle(Input::Resume).send_power, Some(60));
        assert_eq!(s.view().phase, Phase::Active);
        assert_eq!(s.handle(Input::Resume).send_power, None);
        assert_eq!(echo(&mut s, 21, 60).sample.map(|x| x.ride_secs), Some(6));
    }

    #[test]
    fn reconnect_resends_target() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(s.handle(Input::Disconnected).send_power, None);
        assert!(!s.view().connected);
        assert_eq!(s.view().phase, Phase::Active);
        assert_eq!(s.handle(Input::Connected).send_power, Some(60));
        assert!(s.view().connected);
        // Confirmation starts over: 6 statuses without it, the 7th resends.
        for at in 6..=11 {
            assert_eq!(s.handle(status(at, 25, 25, 60)).send_power, None);
        }
        assert_eq!(s.handle(status(12, 25, 25, 60)).send_power, Some(60));
    }

    #[test]
    fn reconnect_while_paused_resends_min() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        s.handle(Input::Pause);
        s.handle(Input::Disconnected);
        assert_eq!(s.view().phase, Phase::Paused);
        assert_eq!(s.handle(Input::Connected).send_power, Some(25));
    }

    #[test]
    fn finishes_at_program_end() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=2099);
        assert!(!s.is_finished());
        let out = echo(&mut s, 2100, 60);
        assert_eq!(out.send_power, Some(25));
        assert_eq!(out.sample.map(|x| x.ride_secs), Some(2100));
        assert_eq!(s.view().phase, Phase::Finished);
        assert_eq!(s.view().ride_secs, 2100);
        assert!(s.is_finished());
        assert_eq!(echo(&mut s, 2101, 60), Output::default());
        assert_eq!(s.handle(Input::Adjust(10)), Output::default());
        assert_eq!(s.view().ride_secs, 2100);
    }

    #[test]
    fn stop_finishes_and_drops_load() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(s.handle(Input::Stop).send_power, Some(25));
        assert!(s.is_finished());
        assert_eq!(s.handle(Input::Stop), Output::default());
        assert_eq!(s.handle(Input::Resume), Output::default());
        assert_eq!(s.view().ride_secs, 5);
    }

    #[test]
    fn connected_only_by_connected_input() {
        let mut s = program();
        start(&mut s);
        assert!(!s.view().connected);
        s.handle(Input::Connected);
        assert!(s.view().connected);
        s.handle(Input::Disconnected);
        // A stale status queued before the disconnect.
        echo(&mut s, 1, 60);
        assert!(!s.view().connected);
    }

    #[test]
    fn finished_resends_min_if_unconfirmed() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(s.handle(Input::Stop).send_power, Some(25));
        for at in 6..=11 {
            assert_eq!(s.handle(status(at, 60, 60, 60)).send_power, None);
        }
        assert_eq!(s.handle(status(12, 60, 60, 60)).send_power, Some(25));
        assert_eq!(s.handle(status(13, 25, 25, 60)).send_power, None);
        assert_eq!(s.handle(status(14, 40, 40, 60)).send_power, None);
        assert!(s.is_finished());
        assert!(!s.view().overridden);
        assert_eq!(s.view().last, Some(st(60, 40, 40)));
    }

    #[test]
    fn min_confirmed_only_after_device_reports_min() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert!(!s.min_confirmed());
        s.handle(Input::Stop);
        assert!(!s.min_confirmed());
        s.handle(status(6, 60, 60, 60));
        assert!(!s.min_confirmed());
        s.handle(status(7, 25, 25, 60));
        assert!(s.min_confirmed());

        // A device value accepted instead of the minimum doesn't count.
        let mut s = program();
        start(&mut s);
        s.handle(Input::Stop);
        for at in 1..=14 {
            s.handle(status(at, 60, 60, 60));
        }
        assert!(!s.min_confirmed());
    }

    #[test]
    fn finished_resends_min_on_reconnect() {
        let mut s = program();
        start(&mut s);
        s.handle(Input::Connected);
        s.handle(Input::Stop);
        s.handle(Input::Disconnected);
        assert!(!s.view().connected);
        assert_eq!(s.handle(Input::Connected).send_power, Some(25));
        assert!(s.view().connected);
        assert!(s.is_finished());
    }

    fn auto_paused() -> Session {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=9);
        for at in 10..=12 {
            echo(&mut s, at, 0);
        }
        assert_eq!(echo(&mut s, 13, 0).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::AutoPaused);
        s
    }

    #[test]
    fn auto_pause_finishes_after_ten_minutes() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=9);
        for at in 10..=12 {
            echo(&mut s, at, 0);
        }
        let secs = s.view().ride_secs;
        assert_eq!(echo(&mut s, 13, 0).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::AutoPaused);
        for at in 14..=(13 + 599) {
            assert_eq!(echo(&mut s, at, 0), Output::default(), "at {at}");
        }
        assert_eq!(s.view().phase, Phase::AutoPaused);
        let out = echo(&mut s, 13 + 600, 0);
        assert_eq!(out.send_power, Some(25));
        assert_eq!(out.sample, None);
        assert!(s.is_finished());
        assert_eq!(s.view().ride_secs, secs);
    }

    #[test]
    fn manual_pause_does_not_auto_finish() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        s.handle(Input::Pause);
        for at in 6..=(6 + 20 * 60) {
            echo(&mut s, at, 0);
        }
        assert_eq!(s.view().phase, Phase::Paused);
    }

    #[test]
    fn resume_before_ten_minutes_continues() {
        let mut s = auto_paused();
        for at in 14..=(13 + 540) {
            echo(&mut s, at, 0);
        }
        assert_eq!(s.view().phase, Phase::AutoPaused);
        assert_eq!(echo(&mut s, 13 + 541, 60).send_power, Some(60));
        assert_eq!(s.view().phase, Phase::Active);
    }

    #[test]
    fn autopaused_resends_min_on_reconnect() {
        let mut s = auto_paused();
        s.handle(Input::Disconnected);
        assert_eq!(s.handle(Input::Connected).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::AutoPaused);
    }

    #[test]
    fn cockpit_change_is_ignored_while_auto_paused() {
        let mut s = auto_paused();
        assert_eq!(s.handle(status(14, 25, 0, 0)).send_power, None);
        assert_eq!(s.handle(status(15, 40, 0, 0)).send_power, None);
        assert!(!s.view().overridden);
        assert_eq!(s.view().target_watts, 60);
        assert_eq!(s.handle(status(16, 40, 0, 60)).send_power, Some(60));
        assert!(!s.view().overridden);
    }

    #[test]
    fn pause_from_auto_pause_holds_until_resume() {
        let mut s = auto_paused();
        assert_eq!(s.handle(Input::Pause).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::Paused);
        assert_eq!(echo(&mut s, 14, 60), Output::default());
        assert_eq!(s.view().phase, Phase::Paused);
        assert_eq!(s.handle(Input::Resume).send_power, Some(60));
        assert_eq!(s.view().phase, Phase::Active);
    }

    #[test]
    fn stop_from_every_phase_drops_load() {
        let mut waiting = program();
        assert_eq!(waiting.handle(Input::Stop).send_power, Some(25));
        assert!(waiting.is_finished());

        let mut paused = program();
        start(&mut paused);
        paused.handle(Input::Pause);
        assert_eq!(paused.handle(Input::Stop).send_power, Some(25));
        assert!(paused.is_finished());

        let mut auto = auto_paused();
        assert_eq!(auto.handle(Input::Stop).send_power, Some(25));
        assert!(auto.is_finished());
    }

    #[test]
    fn override_survives_pause_within_segment() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=650);
        assert_eq!(s.handle(Input::Adjust(10)).send_power, Some(160));
        s.handle(Input::Pause);
        echo(&mut s, 651, 60);
        assert_eq!(s.handle(Input::Resume).send_power, Some(160));
        assert!(s.view().overridden);
        assert_eq!(echo(&mut s, 652, 60).send_power, None);
        assert_eq!(s.view().target_watts, 160);
    }

    #[test]
    fn accept_while_paused_keeps_target() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(s.handle(Input::Pause).send_power, Some(25));
        for at in 6..=19 {
            let expected = if at == 12 { Some(25) } else { None };
            assert_eq!(
                s.handle(status(at, 40, 40, 60)).send_power,
                expected,
                "at {at}"
            );
        }
        assert_eq!(s.handle(status(20, 40, 40, 60)).send_power, None);
        assert_eq!(s.view().target_watts, 60);
        assert!(!s.view().overridden);
        assert_eq!(s.handle(Input::Resume).send_power, Some(60));
    }

    #[test]
    fn resend_on_auto_pause_trigger_gives_min() {
        let mut s = program();
        start(&mut s);
        assert_eq!(ride(&mut s, 1..=600).last(), Some(&(600, 150)));
        for at in 601..=606 {
            let rpm = if at < 604 { 60 } else { 0 };
            assert_eq!(s.handle(status(at, 80, 0, rpm)).send_power, None);
        }
        // 7th unconfirmed status (would resend 150) and 3 s without rpm.
        assert_eq!(s.handle(status(607, 80, 0, 0)).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::AutoPaused);
    }

    #[test]
    fn resend_on_program_end_gives_min() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=2093);
        assert_eq!(s.handle(Input::Adjust(100)).send_power, Some(160));
        for at in 2094..=2099 {
            assert_eq!(s.handle(status(at, 60, 60, 60)).send_power, None);
        }
        // 7th unconfirmed status (would resend 160) and the program ends.
        assert_eq!(s.handle(status(2100, 60, 60, 60)).send_power, Some(25));
        assert!(s.is_finished());
    }

    fn tick(at_secs: u64) -> Input {
        Input::Tick {
            at: Duration::from_secs(at_secs),
        }
    }

    #[test]
    fn tick_finishes_auto_pause_after_ten_minutes_without_statuses() {
        let mut s = auto_paused();
        assert_eq!(s.handle(tick(13 + 599)), Output::default());
        assert_eq!(s.view().phase, Phase::AutoPaused);
        assert_eq!(s.handle(tick(13 + 600)).send_power, Some(25));
        assert!(s.is_finished());
        assert_eq!(s.handle(tick(13 + 601)), Output::default());
    }

    #[test]
    fn silence_while_active_auto_pauses_and_pedalling_continues_ride() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=9);
        // 4 s and exactly 5 s of silence are still fine.
        for at in 10..=14 {
            assert_eq!(s.handle(tick(at)), Output::default(), "at {at}");
            assert_eq!(s.view().phase, Phase::Active);
        }
        // 6 s without any status.
        assert_eq!(s.handle(tick(15)).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::AutoPaused);
        s.handle(Input::Disconnected);
        assert_eq!(s.handle(tick(30)), Output::default());
        // A 20 s USB blip: the same ride goes on.
        assert_eq!(s.handle(Input::Connected).send_power, Some(25));
        assert_eq!(s.handle(status(33, 25, 25, 60)).send_power, Some(60));
        assert_eq!(s.view().phase, Phase::Active);
        assert_eq!(s.view().ride_secs, 9);
        assert_eq!(echo(&mut s, 34, 60).sample.map(|x| x.ride_secs), Some(10));
    }

    #[test]
    fn silence_after_power_off_finishes_after_ten_minutes() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=9);
        s.handle(Input::Disconnected);
        assert_eq!(s.handle(tick(15)).send_power, Some(25));
        assert_eq!(s.handle(tick(15 + 599)), Output::default());
        assert_eq!(s.handle(tick(15 + 600)).send_power, Some(25));
        assert!(s.is_finished());
        assert_eq!(s.view().ride_secs, 9);
    }

    #[test]
    fn resume_restarts_silence_clock() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        s.handle(Input::Pause);
        assert_eq!(s.handle(tick(100)), Output::default());
        assert_eq!(s.handle(Input::Resume).send_power, Some(60));
        assert_eq!(s.handle(tick(101)), Output::default());
        assert_eq!(s.handle(tick(106)), Output::default());
        assert_eq!(s.view().phase, Phase::Active);
        assert_eq!(s.handle(tick(107)).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::AutoPaused);
    }

    #[test]
    fn manual_pause_ignores_silence() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        s.handle(Input::Pause);
        for at in 6..=(6 + 20 * 60) {
            assert_eq!(s.handle(tick(at)), Output::default());
        }
        assert_eq!(s.view().phase, Phase::Paused);
    }

    #[test]
    fn waiting_finishes_after_ten_minutes_without_pedalling() {
        let mut s = program();
        assert_eq!(s.handle(tick(599)), Output::default());
        assert_eq!(s.handle(status(599, 25, 0, 0)), Output::default());
        assert_eq!(s.view().phase, Phase::Waiting);
        assert_eq!(s.handle(tick(600)).send_power, Some(25));
        assert!(s.is_finished());

        let mut s = program();
        assert_eq!(s.handle(status(600, 25, 0, 0)).send_power, Some(25));
        assert!(s.is_finished());
        assert_eq!(s.view().ride_secs, 0);
    }

    /// Feeds statuses with the device target `device` from `from` to `to` and
    /// returns every `(at, send_power)`.
    fn feed_device(
        s: &mut Session,
        device: u16,
        rpm: u16,
        ats: std::ops::RangeInclusive<u64>,
    ) -> Vec<(u64, u16)> {
        ats.filter_map(|at| {
            s.handle(status(at, device, 0, rpm))
                .send_power
                .map(|w| (at, w))
        })
        .collect()
    }

    #[test]
    fn accepted_value_while_paused_retries_min_every_15s() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(s.handle(Input::Pause).send_power, Some(25));
        // Resend at 12, accepted at 19, retried at 34, resend at 41, accepted at 48, retried at 63.
        assert_eq!(
            feed_device(&mut s, 40, 60, 6..=63),
            vec![(12, 25), (34, 25), (41, 25), (63, 25)]
        );
        // The device takes it: no more retries.
        assert_eq!(feed_device(&mut s, 25, 60, 64..=100), vec![]);
        assert_eq!(s.view().target_watts, 60);
        assert_eq!(s.handle(Input::Resume).send_power, Some(60));
    }

    #[test]
    fn accepted_value_while_auto_paused_retries_min_every_15s() {
        let mut s = auto_paused();
        assert_eq!(
            feed_device(&mut s, 40, 0, 14..=42),
            vec![(20, 25), (42, 25)]
        );
        // A cockpit change to the minimum ends the retries.
        assert_eq!(feed_device(&mut s, 25, 0, 43..=80), vec![]);
        assert_eq!(s.view().phase, Phase::AutoPaused);
    }

    #[test]
    fn accepted_value_after_finish_retries_min_every_15s() {
        let mut s = program();
        start(&mut s);
        ride(&mut s, 1..=5);
        assert_eq!(s.handle(Input::Stop).send_power, Some(25));
        assert_eq!(
            feed_device(&mut s, 60, 60, 6..=34),
            vec![(12, 25), (34, 25)]
        );
        assert!(!s.min_confirmed());
        assert_eq!(feed_device(&mut s, 25, 60, 35..=35), vec![]);
        assert!(s.min_confirmed());
    }

    #[test]
    fn integrates_distance_and_energy() {
        let mut s = Session::new(None, DeviceLimits::default());
        let fixed = |at: u64| Input::Status {
            status: Status {
                speed_x10: 300,
                ..st(86, 50, 100)
            },
            at: Duration::from_secs(at),
        };
        s.handle(fixed(0));
        for at in 1..=3600 {
            s.handle(fixed(at));
        }
        let v = s.view();
        assert_eq!(v.ride_secs, 3600);
        assert!((v.distance_m - 30000.0).abs() < 1e-6, "{}", v.distance_m);
        assert!((v.energy_kj - 360.0).abs() < 1e-6, "{}", v.energy_kj);
        assert!(!s.is_finished());
    }

    // --- Route mode -------------------------------------------------------

    /// Straight line northwards at constant `grade` (rise/run), `len` m.
    fn ramp(len: f64, grade: f64) -> Arc<Route> {
        let pts: Vec<[f64; 3]> = (0..=(len / 10.0) as usize)
            .map(|i| [0.0, i as f64 * 10.0, 100.0 + grade * i as f64 * 10.0])
            .collect();
        Arc::new(crate::route::from_local(&pts).unwrap().0)
    }

    fn route_session(route: &Arc<Route>, difficulty_pct: u8) -> Session {
        let settings = RouteSettings {
            difficulty_pct,
            curve_max_deg: 90,
        };
        Session::with_route(route.clone(), settings, 80.0, DeviceLimits::default())
    }

    fn half(i: u64) -> Duration {
        Duration::from_millis(i * 500)
    }

    /// A status at half-second step `i` from a device that has taken over the last value sent.
    fn route_echo(s: &mut Session, i: u64, rpm: u16) -> Output {
        let w = s.link.map_or(25, |l| l.watts);
        s.handle(Input::Status {
            status: st(rpm, w, w),
            at: half(i),
        })
    }

    fn rv(s: &Session) -> RouteView {
        s.view().route.expect("route view")
    }

    /// Pedal speed in m/s in the session's current gear.
    fn v_pedal(s: &Session, rpm: f64) -> f64 {
        let v = rv(s);
        rpm / 60.0 * f64::from(v.front) / f64::from(v.rear) * 2.10
    }

    #[test]
    fn route_ride_sets_power_from_cadence_and_gear() {
        let route = ramp(2000.0, 0.0);
        let mut s = route_session(&route, 100);
        assert_eq!(s.view().phase, Phase::Waiting);
        let v = v_pedal(&s, 90.0);
        let want = DeviceLimits::default().clamp(crate::drive::power(v, 0.0, 90.0).round() as i32);
        assert_eq!(route_echo(&mut s, 0, 90).send_power, Some(want));
        assert_eq!(s.view().phase, Phase::Active);
        for i in 1..=10 {
            assert_eq!(route_echo(&mut s, i, 90).send_power, None, "i {i}");
        }
        let view = s.view();
        assert_eq!(view.target_watts, want);
        let r = view.route.unwrap();
        assert!((r.speed_kmh - v * 3.6).abs() < 1e-9, "{}", r.speed_kmh);
        assert_eq!(view.last.unwrap().speed_x10, (v * 36.0).round() as u16);
        assert!((r.pos_m - v * 5.0).abs() < 1e-6, "{}", r.pos_m);
        assert!((view.distance_m - r.pos_m).abs() < 1e-9);
        assert_eq!(r.length_m, route.length_m());
        assert_eq!(r.difficulty_pct, 100);
        assert_eq!(r.curve_max_deg, 90);
        assert!(view.segment_index.is_none() && view.program_secs.is_none());
    }

    #[test]
    fn route_ride_shift_raises_power() {
        let route = ramp(2000.0, 0.0);
        let mut s = route_session(&route, 100);
        for i in 0..=10 {
            route_echo(&mut s, i, 90);
        }
        let (w0, g0) = (s.view().target_watts, rv(&s).gear);
        assert_eq!(s.handle(Input::Shift(1)).send_power, None);
        assert_eq!(rv(&s).gear, g0 + 1);
        let w1 = route_echo(&mut s, 11, 90).send_power.expect("new power");
        assert!(w1 > w0, "{w0} -> {w1}");
        assert_eq!(s.view().target_watts, w1);
        let r = rv(&s);
        assert_eq!(usize::from(r.gear_count), crate::drive::gears().len());
        let g = crate::drive::gears()[usize::from(r.gear) - 1];
        assert_eq!((r.front, r.rear), (g.front, g.rear));
    }

    #[test]
    fn route_ride_difficulty_change() {
        let route = ramp(2000.0, 0.08);
        let mut s = route_session(&route, 100);
        s.handle(Input::Shift(-4));
        for i in 0..=10 {
            route_echo(&mut s, i, 90);
        }
        let w0 = s.view().target_watts;
        assert_eq!(s.handle(Input::Difficulty(50)).send_power, None);
        assert_eq!(rv(&s).difficulty_pct, 50);
        let w1 = route_echo(&mut s, 11, 90).send_power.expect("new power");
        assert!(w1 < w0, "{w0} -> {w1}");
        // The real grade is shown, not the scaled one.
        assert!((rv(&s).grade_pct - 8.0).abs() < 0.1, "{}", rv(&s).grade_pct);
    }

    #[test]
    fn route_ride_ignores_cockpit_change_and_adjust() {
        let route = ramp(2000.0, 0.0);
        let mut s = route_session(&route, 100);
        for i in 0..=10 {
            route_echo(&mut s, i, 90);
        }
        let w = s.view().target_watts;
        assert_eq!(s.handle(Input::Adjust(10)).send_power, None);
        assert_eq!(s.view().target_watts, w);
        let cockpit = |i| Input::Status {
            status: st(90, w + 20, w),
            at: half(i),
        };
        assert_eq!(s.handle(cockpit(11)).send_power, None);
        assert!(!s.view().overridden);
        assert_eq!(s.view().target_watts, w);
        assert_eq!(s.handle(cockpit(12)).send_power, Some(w));
        assert!(!s.view().overridden);
        assert_eq!(route_echo(&mut s, 13, 90).send_power, None);
    }

    #[test]
    fn route_ride_rolls_downhill_without_auto_pause() {
        let route = ramp(3000.0, -0.06);
        let mut s = route_session(&route, 100);
        for i in 0..=10 {
            route_echo(&mut s, i, 90);
        }
        let mut pos = rv(&s).pos_m;
        for i in 11..=50 {
            route_echo(&mut s, i, 0);
            assert_eq!(s.view().phase, Phase::Active, "i {i}");
            let now = rv(&s).pos_m;
            assert!(now > pos, "i {i}");
            pos = now;
        }
        assert_eq!(s.view().target_watts, 25);
        assert!(
            rv(&s).speed_kmh > v_pedal(&s, 90.0) * 3.6,
            "{}",
            rv(&s).speed_kmh
        );
    }

    #[test]
    fn route_ride_pauses_when_stopped_on_a_climb() {
        let route = ramp(2000.0, 0.06);
        let mut s = route_session(&route, 100);
        for i in 0..=10 {
            route_echo(&mut s, i, 90);
        }
        let mut stopped = None;
        let mut paused = None;
        for i in 11..=200 {
            let out = route_echo(&mut s, i, 0);
            if s.view().phase == Phase::AutoPaused {
                assert_eq!(out.send_power, Some(25));
                paused = Some(i);
                break;
            }
            if stopped.is_none() && rv(&s).speed_kmh < 1.0 {
                stopped = Some(i);
            }
        }
        let (stopped, paused) = (stopped.expect("slowed down"), paused.expect("paused"));
        // Rolling on for more than 3 s after pedalling stopped, then 3 s below 1 km/h.
        assert!(stopped > 11 + 6, "stopped {stopped}");
        assert!(
            (stopped + 6..=stopped + 7).contains(&paused),
            "stopped {stopped} paused {paused}"
        );
        let pos = rv(&s).pos_m;
        for i in paused + 1..=paused + 10 {
            route_echo(&mut s, i, 0);
        }
        assert_eq!(rv(&s).pos_m, pos);
    }

    #[test]
    fn route_ride_does_not_start_while_rolling_start_without_pedalling() {
        let route = ramp(2000.0, -0.06);
        let mut s = route_session(&route, 100);
        for i in 0..=10 {
            assert_eq!(route_echo(&mut s, i, 0).send_power, None);
        }
        assert_eq!(s.view().phase, Phase::Waiting);
        assert_eq!(rv(&s).pos_m, 0.0);
    }

    #[test]
    fn route_ride_keeps_position_across_disconnect() {
        let route = ramp(2000.0, 0.0);
        let mut s = route_session(&route, 100);
        for i in 0..=20 {
            route_echo(&mut s, i, 90);
        }
        let (pos, secs) = (rv(&s).pos_m, s.view().ride_secs);
        let step = v_pedal(&s, 90.0) * 0.5;
        s.handle(Input::Disconnected);
        for at in 11..=40 {
            s.handle(tick(at));
        }
        assert_eq!(s.view().phase, Phase::AutoPaused);
        assert_eq!(s.handle(Input::Connected).send_power, Some(25));
        route_echo(&mut s, 82, 90);
        assert_eq!(s.view().phase, Phase::Active);
        assert_eq!(rv(&s).pos_m, pos);
        let mut prev = (pos, secs);
        for i in 83..=90 {
            route_echo(&mut s, i, 90);
            let now = (rv(&s).pos_m, s.view().ride_secs);
            assert!(
                (now.0 - prev.0 - step).abs() < 1e-6,
                "i {i}: {} -> {}",
                prev.0,
                now.0
            );
            assert!(now.1 <= prev.1 + 1, "i {i}");
            prev = now;
        }
        assert_eq!(s.view().ride_secs, secs + 4);
    }

    #[test]
    fn route_ride_finishes_at_the_end() {
        let route = ramp(300.0, 0.0);
        let mut s = route_session(&route, 100);
        let mut last = None;
        for i in 0..=400 {
            last = route_echo(&mut s, i, 90).send_power.or(last);
            if s.is_finished() {
                break;
            }
        }
        assert_eq!(s.view().phase, Phase::Finished);
        assert_eq!(last, Some(25));
        assert_eq!(rv(&s).pos_m, route.length_m());
        assert_eq!(s.view().distance_m, route.length_m());
    }

    #[test]
    fn route_samples_carry_virtual_speed_position_and_gear() {
        let route = ramp(2000.0, 0.0);
        let mut s = route_session(&route, 100);
        route_echo(&mut s, 0, 90);
        let mut samples = Vec::new();
        for i in 1..=6 {
            if let Some(sample) = route_echo(&mut s, i, 90).sample {
                let r = rv(&s);
                assert_eq!(sample.route_m, Some(r.pos_m));
                assert_eq!(sample.gear, Some(r.gear));
                assert_eq!(sample.status.speed_x10, (r.speed_kmh * 10.0).round() as u16);
                // The device's own speed (rpm 90 -> 31.5 km/h) is replaced.
                assert_ne!(sample.status.speed_x10, 315);
                assert_eq!(sample.target_watts, s.view().target_watts);
                samples.push(sample.ride_secs);
            }
        }
        assert_eq!(samples, vec![1, 2, 3]);
    }

    #[test]
    fn watt_program_samples_have_no_route_fields() {
        let mut s = program();
        start(&mut s);
        let sample = echo(&mut s, 1, 60).sample.unwrap();
        assert_eq!((sample.route_m, sample.gear), (None, None));
        assert!(s.view().route.is_none());
        // Shifting is ignored outside route mode.
        assert_eq!(s.handle(Input::Shift(1)).send_power, None);
        assert_eq!(s.handle(Input::Difficulty(50)).send_power, None);
    }

    #[test]
    fn watt_program_unchanged_with_half_second_statuses() {
        let mut whole = program();
        start(&mut whole);
        let want = ride(&mut whole, 1..=750);

        let mut s = program();
        start(&mut s);
        let mut sends = Vec::new();
        let mut samples = Vec::new();
        for i in 1..=1500u64 {
            let w = s.link.map_or(25, |l| l.watts);
            let out = s.handle(Input::Status {
                status: st(60, w, w),
                at: half(i),
            });
            if let Some(p) = out.send_power {
                sends.push((u64::from(s.view().ride_secs), p));
            }
            if let Some(sample) = out.sample {
                samples.push(sample.ride_secs);
            }
        }
        assert_eq!(sends, want);
        assert_eq!(samples, (1..=750).collect::<Vec<_>>());
        // The cockpit override still works.
        assert_eq!(s.view().target_watts, 80);
        let cockpit = Input::Status {
            status: st(60, 100, 90),
            at: half(1501),
        };
        assert_eq!(s.handle(cockpit).send_power, None);
        assert!(s.view().overridden);
        assert_eq!(s.view().target_watts, 100);
    }

    /// Pedals down a 6 % descent, then freewheels until faster than the pedals;
    /// the next half-second step is 41.
    fn coasting_downhill() -> Session {
        let route = ramp(3000.0, -0.06);
        let mut s = route_session(&route, 100);
        for i in 0..=10 {
            route_echo(&mut s, i, 90);
        }
        for i in 11..=40 {
            route_echo(&mut s, i, 0);
        }
        assert!(
            rv(&s).speed_kmh > v_pedal(&s, 90.0) * 3.6 + 5.0,
            "{}",
            rv(&s).speed_kmh
        );
        s
    }

    fn assert_standing(s: &Session) {
        assert_eq!(rv(s).speed_kmh, 0.0);
        assert_eq!(s.view().last.unwrap().speed_x10, 0);
    }

    fn assert_at_pedal_speed(s: &Session) {
        assert_eq!(s.view().phase, Phase::Active);
        assert!(
            (rv(s).speed_kmh - v_pedal(s, 90.0) * 3.6).abs() < 1e-9,
            "{}",
            rv(s).speed_kmh
        );
    }

    #[test]
    fn route_pause_and_resume_start_from_standstill() {
        let mut s = coasting_downhill();
        assert_eq!(s.handle(Input::Pause).send_power, Some(25));
        assert_standing(&s);
        let pos = rv(&s).pos_m;
        for i in 41..=50 {
            route_echo(&mut s, i, 90);
            assert_standing(&s);
        }
        assert_eq!(rv(&s).pos_m, pos);
        assert!(s.handle(Input::Resume).send_power.is_some());
        assert_at_pedal_speed(&s);
    }

    #[test]
    fn route_resume_sends_power_for_current_gear_and_cadence() {
        let route = ramp(2000.0, 0.0);
        let mut s = route_session(&route, 100);
        for i in 0..=10 {
            route_echo(&mut s, i, 90);
        }
        let before = s.view().target_watts;
        s.handle(Input::Pause);
        route_echo(&mut s, 11, 90);
        s.handle(Input::Shift(3));
        let v = v_pedal(&s, 90.0);
        let want = DeviceLimits::default().clamp(crate::drive::power(v, 0.0, 90.0).round() as i32);
        assert!(want > before, "{before} -> {want}");
        assert_eq!(s.handle(Input::Resume).send_power, Some(want));
        assert_eq!(s.view().target_watts, want);
    }

    #[test]
    fn route_silence_pause_resumes_from_standstill() {
        let mut s = coasting_downhill();
        s.handle(Input::Disconnected);
        for at in 21..=27 {
            s.handle(tick(at));
        }
        assert_eq!(s.view().phase, Phase::AutoPaused);
        assert_standing(&s);
        assert_eq!(s.handle(Input::Connected).send_power, Some(25));
        route_echo(&mut s, 60, 90);
        assert_at_pedal_speed(&s);
    }

    #[test]
    fn route_hold_pauses_from_standstill_until_released() {
        let mut s = coasting_downhill();
        assert_eq!(hold_at(&mut s, true, half(41)).send_power, Some(25));
        assert_eq!(s.view().phase, Phase::AutoPaused);
        assert_standing(&s);
        let pos = rv(&s).pos_m;
        for i in 42..=50 {
            route_echo(&mut s, i, 90);
            assert_eq!(s.view().phase, Phase::AutoPaused);
            assert_standing(&s);
        }
        assert_eq!(rv(&s).pos_m, pos);
        hold_at(&mut s, false, half(51));
        route_echo(&mut s, 52, 90);
        assert_at_pedal_speed(&s);
    }

    fn hold_at(s: &mut Session, on: bool, at: Duration) -> Output {
        s.handle(Input::Hold { on, at })
    }

    #[test]
    fn route_recovery_pauses_from_standstill() {
        let mut s = coasting_downhill();
        let w = s.view().target_watts;
        let rec = Input::Status {
            status: Status {
                recovery: true,
                elapsed_secs: 59,
                ..st(0, w, 0)
            },
            at: half(41),
        };
        assert_eq!(s.handle(rec), Output::default());
        assert_eq!(s.view().phase, Phase::AutoPaused);
        assert_standing(&s);
        route_echo(&mut s, 42, 90);
        assert_at_pedal_speed(&s);
    }

    #[test]
    fn finished_route_shows_virtual_standstill() {
        let route = ramp(300.0, 0.0);
        let mut s = route_session(&route, 100);
        let mut i = 0;
        while !s.is_finished() {
            route_echo(&mut s, i, 90);
            i += 1;
        }
        route_echo(&mut s, i, 90);
        assert_standing(&s);
    }
}
