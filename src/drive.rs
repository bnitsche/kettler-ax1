//! Virtual bike for GPX routes: cadence x gear -> speed, and the power the
//! ergometer must set. Freewheels downhill and brakes for curves.

use serde::Serialize;

use crate::elevation::BIKE_KG;
use crate::route::Route;

const WHEEL_M: f64 = 2.10;
const CRR: f64 = 0.005;
const CDA: f64 = 0.32;
const RHO: f64 = 1.2;
const ETA: f64 = 0.97;
const G: f64 = 9.81;
const MAX_MS: f64 = 70.0 / 3.6;
const BRAKE_DECEL: f64 = 3.0;
const LOOK_AHEAD_M: f64 = 150.0;
const LOOK_STEP_M: f64 = 10.0;
const CHAINRINGS: [u8; 2] = [34, 50];
const SPROCKETS: [u8; 11] = [11, 12, 13, 14, 16, 18, 20, 22, 25, 28, 32];

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Gear {
    pub front: u8,
    pub rear: u8,
}

impl Gear {
    pub fn ratio(self) -> f64 {
        f64::from(self.front) / f64::from(self.rear)
    }
}

/// All usable gears by ascending ratio; ratios less than 4 % above the last
/// kept one are dropped.
pub fn gears() -> Vec<Gear> {
    let mut all: Vec<Gear> = CHAINRINGS
        .iter()
        .flat_map(|&front| SPROCKETS.iter().map(move |&rear| Gear { front, rear }))
        .collect();
    all.sort_by(|a, b| a.ratio().total_cmp(&b.ratio()));
    let mut out: Vec<Gear> = Vec::new();
    for g in all {
        if out.last().is_none_or(|l| g.ratio() >= l.ratio() * 1.04) {
            out.push(g);
        }
    }
    out
}

fn gear_speed_ms(gear: Gear, rpm: f64) -> f64 {
    rpm / 60.0 * gear.ratio() * WHEEL_M
}

/// Index of the gear giving the speed closest to 25 km/h at 85 rpm.
pub fn start_gear(gears: &[Gear]) -> usize {
    let target = 25.0 / 3.6;
    let dist = |g: &Gear| (gear_speed_ms(*g, 85.0) - target).abs();
    gears
        .iter()
        .enumerate()
        .min_by(|a, b| dist(a.1).total_cmp(&dist(b.1)))
        .map_or(0, |(i, _)| i)
}

/// Force opposing motion at speed `v_ms` on `grade` (rise/run), in N.
fn resistance(v_ms: f64, grade: f64, mass_kg: f64) -> f64 {
    let theta = grade.atan();
    mass_kg * G * (CRR * theta.cos() + theta.sin()) + 0.5 * RHO * CDA * v_ms * v_ms
}

/// Power the rider must deliver (W) to hold `v_ms` on `grade`; never negative.
pub fn power(v_ms: f64, grade: f64, mass_kg: f64) -> f64 {
    (resistance(v_ms, grade, mass_kg) * v_ms / ETA).max(0.0)
}

#[derive(Debug, Clone)]
pub struct Drive {
    pub pos_m: f64,
    pub v_ms: f64,
    pub gear: usize,
    pub difficulty_pct: u8,
    mass_kg: f64,
    gears: Vec<Gear>,
}

impl Drive {
    pub fn new(rider_kg: f64, difficulty_pct: u8) -> Self {
        let gears = gears();
        let gear = start_gear(&gears);
        let mut d = Drive {
            pos_m: 0.0,
            v_ms: 0.0,
            gear,
            difficulty_pct: 0,
            mass_kg: rider_kg + BIKE_KG,
            gears,
        };
        d.set_difficulty(difficulty_pct);
        d
    }

    pub fn shift(&mut self, delta: i8) {
        let max = self.gears.len() as i32 - 1;
        self.gear = (self.gear as i32 + i32::from(delta)).clamp(0, max) as usize;
    }

    /// Clamped to 0..=100 and rounded to a multiple of 10.
    pub fn set_difficulty(&mut self, pct: u8) {
        self.difficulty_pct = ((u16::from(pct.min(100)) + 5) / 10 * 10) as u8;
    }

    pub fn gears(&self) -> &[Gear] {
        &self.gears
    }

    /// Advance by `dt` seconds at `rpm`; returns the power to set in W
    /// (unclamped, >= 0).
    pub fn step(&mut self, route: &Route, rpm: u16, dt: f64) -> f64 {
        let g = route.grade_at(self.pos_m);
        let g_eff = if g > 0.0 {
            g * f64::from(self.difficulty_pct) / 100.0
        } else {
            g
        };
        let v_pedal = gear_speed_ms(self.gears[self.gear], f64::from(rpm));
        // Speed after coasting this step: chain slack, then curve braking.
        let a = -resistance(self.v_ms, g_eff, self.mass_kg) / self.mass_kg;
        let mut v_coast = self.v_ms + a * dt;
        let allowed = self.allowed_ms(route);
        if v_coast > allowed {
            v_coast = (v_coast - BRAKE_DECEL * dt).max(allowed);
        }
        // The legs drive the wheel only when faster than coasting, so a
        // small cadence dip on a climb stays engaged instead of flickering.
        let watts = if rpm > 0 && v_pedal >= v_coast {
            self.v_ms = v_pedal;
            power(v_pedal, g_eff, self.mass_kg)
        } else {
            self.v_ms = v_coast;
            0.0
        };
        self.v_ms = self.v_ms.clamp(0.0, MAX_MS);
        self.pos_m = (self.pos_m + self.v_ms * dt).min(route.length_m());
        watts
    }

    /// Highest speed from which every curve within the look-ahead can still
    /// be reached by braking at `BRAKE_DECEL`.
    fn allowed_ms(&self, route: &Route) -> f64 {
        let mut allowed = f64::INFINITY;
        let mut ahead = 0.0;
        while ahead <= LOOK_AHEAD_M {
            let d = self.pos_m + ahead;
            if d > route.length_m() {
                break;
            }
            let safe = route.safe_kmh_at(d) / 3.6;
            allowed = allowed.min((safe * safe + 2.0 * BRAKE_DECEL * ahead).sqrt());
            ahead += LOOK_STEP_M;
        }
        allowed
    }

    pub fn finished(&self, route: &Route) -> bool {
        self.pos_m >= route.length_m()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::route::from_local;

    /// Straight line northwards at constant `grade` (rise/run), `len` m.
    fn ramp(len: f64, grade: f64) -> Route {
        let pts: Vec<[f64; 3]> = (0..=(len / 10.0) as usize)
            .map(|i| [0.0, i as f64 * 10.0, 100.0 + grade * i as f64 * 10.0])
            .collect();
        from_local(&pts).unwrap().0
    }

    /// Straight descent of 600 m, then a hairpin of radius 15 m, then 300 m.
    fn hairpin_route(grade: f64) -> Route {
        let r = 15.0;
        let mut xy: Vec<[f64; 2]> = (0..60).map(|i| [0.0, i as f64 * 10.0]).collect();
        for k in 0..=20 {
            let a = std::f64::consts::PI * k as f64 / 20.0;
            xy.push([r - r * a.cos(), 600.0 + r * a.sin()]);
        }
        for i in 1..=30 {
            xy.push([2.0 * r, 600.0 - i as f64 * 10.0]);
        }
        let mut s = 0.0;
        let mut pts = Vec::new();
        for (i, p) in xy.iter().enumerate() {
            if i > 0 {
                s += (p[0] - xy[i - 1][0]).hypot(p[1] - xy[i - 1][1]);
            }
            pts.push([p[0], p[1], 500.0 + grade * s]);
        }
        from_local(&pts).unwrap().0
    }

    fn v_pedal(d: &Drive, rpm: f64) -> f64 {
        gear_speed_ms(d.gears()[d.gear], rpm)
    }

    #[test]
    fn gear_list_is_increasing_and_spans_34_32_to_50_11() {
        let g = gears();
        assert!(g.windows(2).all(|w| w[0].ratio() < w[1].ratio()));
        assert_eq!(g[0], Gear { front: 34, rear: 32 });
        assert_eq!(*g.last().unwrap(), Gear { front: 50, rear: 11 });
        assert!((14..=22).contains(&g.len()), "len {}", g.len());
    }

    #[test]
    fn start_gear_gives_about_25_kmh_at_85_rpm() {
        let g = gears();
        let kmh = gear_speed_ms(g[start_gear(&g)], 85.0) * 3.6;
        assert!((23.0..=27.0).contains(&kmh), "kmh {kmh}");
    }

    #[test]
    fn flat_power_matches_formula() {
        let route = ramp(2000.0, 0.0);
        let mut d = Drive::new(80.0, 100);
        let v = v_pedal(&d, 85.0);
        let p = d.step(&route, 85, 0.5);
        assert!((p - power(v, 0.0, 90.0)).abs() < 0.5, "p {p}");
        assert_eq!(d.v_ms, v);
    }

    #[test]
    fn climb_costs_more_and_difficulty_scales_it() {
        let route = ramp(2000.0, 0.08);
        let run = |pct| {
            let mut d = Drive::new(80.0, pct);
            d.pos_m = 500.0;
            d.step(&route, 85, 0.5)
        };
        let flat = {
            let mut d = Drive::new(80.0, 100);
            d.step(&ramp(2000.0, 0.0), 85, 0.5)
        };
        let (p0, p50, p100) = (run(0), run(50), run(100));
        assert!(p100 > p50 && p50 > p0, "{p0} {p50} {p100}");
        assert!((p0 - flat).abs() < 0.5);
    }

    #[test]
    fn shift_changes_speed_and_power_and_stops_at_the_ends() {
        let route = ramp(2000.0, 0.0);
        let mut a = Drive::new(80.0, 100);
        let mut b = a.clone();
        b.shift(1);
        let pa = a.step(&route, 85, 0.5);
        let pb = b.step(&route, 85, 0.5);
        assert!(pb > pa && b.v_ms > a.v_ms);
        b.shift(-50);
        assert_eq!(b.gear, 0);
        b.shift(50);
        assert_eq!(b.gear, b.gears().len() - 1);
    }

    #[test]
    fn freewheel_accelerates_downhill_and_caps_at_70() {
        let route = ramp(20_000.0, -0.08);
        let mut d = Drive::new(80.0, 100);
        for i in 0..600 {
            let p = d.step(&route, 0, 0.5);
            assert_eq!(p, 0.0);
            assert!(d.v_ms <= 70.0 / 3.6 + 1e-9);
            if i == 119 {
                assert!(d.v_ms > 15.0 / 3.6, "v {}", d.v_ms);
            }
        }
    }

    #[test]
    fn freewheel_brakes_for_a_hairpin() {
        let route = hairpin_route(-0.08);
        let (d_min, safe_min) = (0..route.length_m() as usize)
            .map(|d| (d as f64, route.safe_kmh_at(d as f64)))
            .fold((0.0, f64::MAX), |a, b| if b.1 < a.1 { b } else { a });
        let mut d = Drive::new(80.0, 100);
        d.v_ms = 60.0 / 3.6;
        while d.pos_m < d_min {
            d.step(&route, 0, 0.5);
        }
        assert!(
            d.v_ms * 3.6 <= safe_min + 3.0,
            "v {} safe {safe_min}",
            d.v_ms * 3.6
        );
    }

    #[test]
    fn pedalling_into_the_hairpin_is_not_braked() {
        let route = hairpin_route(-0.02);
        let mut d = Drive::new(80.0, 100);
        let rpm = (40.0 / 3.6 / (d.gears()[d.gear].ratio() * WHEEL_M) * 60.0).round();
        let want = v_pedal(&d, rpm);
        for _ in 0..200 {
            d.step(&route, rpm as u16, 0.5);
            assert_eq!(d.v_ms, want);
        }
    }

    #[test]
    fn steep_ramp_has_no_nan() {
        let route = ramp(500.0, 0.25);
        let mut d = Drive::new(80.0, 100);
        d.shift(50);
        let p = d.step(&route, 90, 0.5);
        assert!(p.is_finite() && p > 400.0, "p {p}");
        assert!(d.v_ms.is_finite());
    }

    #[test]
    fn small_cadence_dip_on_a_climb_stays_engaged() {
        let route = ramp(5000.0, 0.06);
        let mut d = Drive::new(80.0, 100);
        d.pos_m = 500.0;
        for _ in 0..6 {
            d.step(&route, 90, 0.5);
        }
        let mut prev = d.step(&route, 90, 0.5);
        for i in 0..60 {
            let rpm = [89, 90, 91][i % 3];
            let p = d.step(&route, rpm, 0.5);
            assert!(p > 0.0, "step {i}: power 0");
            assert!(p >= prev * 0.5, "step {i}: {p} after {prev}");
            prev = p;
        }
    }

    #[test]
    fn pedalling_slower_than_rolling_downhill_freewheels() {
        let route = ramp(5000.0, -0.06);
        let mut d = Drive::new(80.0, 100);
        d.v_ms = 50.0 / 3.6;
        let rpm = (30.0 / 3.6 / (d.gears()[d.gear].ratio() * WHEEL_M) * 60.0).round() as u16;
        let before = d.v_ms;
        let p = d.step(&route, rpm, 0.5);
        assert_eq!(p, 0.0);
        assert!(d.v_ms > v_pedal(&d, f64::from(rpm)) + 5.0 / 3.6, "v {}", d.v_ms);
        assert!((d.v_ms - before).abs() < 2.0, "v {}", d.v_ms);
    }

    #[test]
    fn stops_at_the_end() {
        let route = ramp(300.0, 0.0);
        let mut d = Drive::new(80.0, 100);
        for _ in 0..200 {
            d.step(&route, 85, 0.5);
        }
        assert_eq!(d.pos_m, route.length_m());
        assert!(d.finished(&route));
    }
}
