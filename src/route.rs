//! A route read from GPX: cleaned, resampled to a fixed step and smoothed.
//!
//! Distances run along the track (haversine); heights and headings are stored
//! per sample so the drive physics can look them up by distance.

use quick_xml::Reader;
use quick_xml::events::{BytesStart, Event};
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Distance between two samples of a route.
pub const STEP_M: f64 = 10.0;

const EARTH_R: f64 = 6_371_000.0;
const MAX_FILE_BYTES: usize = 10 * 1024 * 1024;
const MIN_LENGTH_M: f64 = 200.0;
const MAX_LENGTH_M: f64 = 300_000.0;
/// Heights further than this from the local median are GPS spikes.
const OUTLIER_M: f64 = 30.0;
/// Points closer than this to their predecessor are duplicates.
const MIN_GAP_M: f64 = 0.5;
const HEIGHT_SMOOTH_M: f64 = 100.0;
const HEADING_SPAN_M: f64 = 20.0;
const HEADING_SMOOTH_M: f64 = 40.0;
/// Comfortable lateral acceleration used to derive the curve speed.
const LATERAL_ACC: f64 = 3.0;
const MAX_SAFE_KMH: f64 = 70.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Route {
    pub step_m: f64,
    pub lat: Vec<f64>,
    pub lon: Vec<f64>,
    /// Smoothed height in metres.
    pub ele: Vec<f32>,
    /// Heading in radians (mathematical: 0 = east, counter-clockwise), continuous.
    pub head: Vec<f32>,
    /// Safe speed through the curve at each sample.
    pub safe_kmh: Vec<f32>,
    /// Cumulative climbing of the smoothed height at each sample, starting at 0.
    pub gain: Vec<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RouteStats {
    pub length_m: f64,
    pub gain_m: f64,
    pub max_ele_m: f64,
    pub min_ele_m: f64,
}

#[derive(Debug, Clone, PartialEq, Error)]
pub enum RouteError {
    #[error("Keine GPX-Datei")]
    NotGpx,
    #[error("Die Datei enthält weniger als 2 Punkte")]
    TooFewPoints,
    #[error("Die Strecke hat keine Höhenangaben")]
    NoElevation,
    #[error("Die Strecke ist kürzer als 200 m")]
    TooShort,
    #[error("Die Strecke ist länger als 300 km")]
    TooLong,
    #[error("Die Datei ist größer als 10 MB")]
    TooLarge,
}

fn attr_f64(e: &BytesStart, name: &str) -> Option<f64> {
    e.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == name)
        .and_then(|a| a.value.trim().parse().ok())
}

fn point_start(e: &BytesStart) -> Option<(f64, f64)> {
    Some((attr_f64(e, "lat")?, attr_f64(e, "lon")?))
}

/// Reads `[lat, lon, ele]` triples: all `trkpt` of all tracks and segments in
/// order, otherwise the `rtept` of the routes. A missing `ele` is NaN.
pub fn parse_gpx(xml: &str) -> Result<Vec<[f64; 3]>, RouteError> {
    if xml.len() > MAX_FILE_BYTES {
        return Err(RouteError::TooLarge);
    }
    let mut reader = Reader::from_str(xml);
    let mut seen_root = false;
    let mut trk: Vec<[f64; 3]> = Vec::new();
    let mut rte: Vec<[f64; 3]> = Vec::new();
    // Point being read: (is trkpt, lat, lon, ele).
    let mut open: Option<(bool, f64, f64, f64)> = None;
    let mut in_ele = false;
    loop {
        match reader.read_event().map_err(|_| RouteError::NotGpx)? {
            Event::Start(e) => match e.local_name().as_ref() {
                "gpx" => seen_root = true,
                name @ ("trkpt" | "rtept") => {
                    open = point_start(&e).map(|(lat, lon)| (name == "trkpt", lat, lon, f64::NAN));
                }
                "ele" => in_ele = open.is_some(),
                _ => {}
            },
            // A self-closing point has no height.
            Event::Empty(e) => match e.local_name().as_ref() {
                "gpx" => seen_root = true,
                name @ ("trkpt" | "rtept") => {
                    if let Some((lat, lon)) = point_start(&e) {
                        let list = if name == "trkpt" { &mut trk } else { &mut rte };
                        list.push([lat, lon, f64::NAN]);
                    }
                }
                _ => {}
            },
            Event::Text(t) if in_ele => {
                if let Some(p) = open.as_mut() {
                    let s: &str = t.as_ref();
                    p.3 = s.trim().parse().unwrap_or(f64::NAN);
                }
            }
            Event::End(e) => match e.local_name().as_ref() {
                "ele" => in_ele = false,
                "trkpt" | "rtept" => {
                    if let Some((is_trk, lat, lon, ele)) = open.take() {
                        let list = if is_trk { &mut trk } else { &mut rte };
                        list.push([lat, lon, ele]);
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    if !seen_root {
        return Err(RouteError::NotGpx);
    }
    let points = if trk.is_empty() { rte } else { trk };
    if points.len() < 2 {
        return Err(RouteError::TooFewPoints);
    }
    if points.iter().all(|p| p[2].is_nan()) {
        return Err(RouteError::NoElevation);
    }
    Ok(points)
}

fn haversine(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (la1, la2) = (a.0.to_radians(), b.0.to_radians());
    let dlat = la2 - la1;
    let dlon = (b.1 - a.1).to_radians();
    let h = (dlat / 2.0).sin().powi(2) + la1.cos() * la2.cos() * (dlon / 2.0).sin().powi(2);
    2.0 * EARTH_R * h.sqrt().asin()
}

fn median(values: &mut [f64]) -> f64 {
    values.sort_by(|a, b| a.total_cmp(b));
    let n = values.len();
    if n % 2 == 1 {
        values[n / 2]
    } else {
        (values[n / 2 - 1] + values[n / 2]) / 2.0
    }
}

/// Centred moving average with `half` neighbours per side; the window shrinks
/// symmetrically at the ends so a linear ramp stays unchanged.
fn smooth(values: &[f64], half: usize) -> Vec<f64> {
    let n = values.len();
    (0..n)
        .map(|i| {
            let h = half.min(i).min(n - 1 - i);
            let window = &values[i - h..=i + h];
            window.iter().sum::<f64>() / window.len() as f64
        })
        .collect()
}

/// Safe speed per sample from the curvature of the (unwrapped) heading:
/// kappa = |dhead| / ds over +-20 m, smoothed over 40 m, v = sqrt(a * r).
fn safe_speeds(head: &[f64]) -> Vec<f32> {
    let n = head.len();
    let reach = (HEADING_SPAN_M / STEP_M).round() as usize;
    let kappa: Vec<f64> = (0..n)
        .map(|i| {
            let (a, b) = (i.saturating_sub(reach), (i + reach).min(n - 1));
            if b == a {
                0.0
            } else {
                (head[b] - head[a]).abs() / ((b - a) as f64 * STEP_M)
            }
        })
        .collect();
    smooth(&kappa, (HEADING_SMOOTH_M / STEP_M / 2.0).round() as usize)
        .iter()
        .map(|&k| {
            let v = if k > 0.0 {
                (LATERAL_ACC / k).sqrt() * 3.6
            } else {
                MAX_SAFE_KMH
            };
            v.min(MAX_SAFE_KMH) as f32
        })
        .collect()
}

/// Cleans the raw points and resamples them every `STEP_M`. Returns the route
/// and the number of discarded points (invalid heights, outliers, duplicates).
pub fn build(points: &[[f64; 3]]) -> Result<(Route, u32), RouteError> {
    if points.len() < 2 {
        return Err(RouteError::TooFewPoints);
    }
    if points.iter().all(|p| !p[2].is_finite()) {
        return Err(RouteError::NoElevation);
    }
    // Missing or zero heights and non-finite coordinates are GPS dropouts.
    let valid: Vec<[f64; 3]> = points
        .iter()
        .copied()
        .filter(|p| p.iter().all(|v| v.is_finite()) && p[2] > 0.0)
        .collect();
    // Spikes: far from the median of the surrounding points (+-3).
    let kept: Vec<[f64; 3]> = (0..valid.len())
        .filter(|&i| {
            let lo = i.saturating_sub(3);
            let hi = (i + 3).min(valid.len() - 1);
            let mut window: Vec<f64> = valid[lo..=hi].iter().map(|p| p[2]).collect();
            (valid[i][2] - median(&mut window)).abs() <= OUTLIER_M
        })
        .map(|i| valid[i])
        .collect();
    // Duplicates: practically no movement since the previous kept point.
    let mut clean: Vec<[f64; 3]> = Vec::with_capacity(kept.len());
    for p in kept {
        if let Some(last) = clean.last()
            && haversine((last[0], last[1]), (p[0], p[1])) < MIN_GAP_M
        {
            continue;
        }
        clean.push(p);
    }
    let dropped = (points.len() - clean.len()) as u32;
    if clean.len() < 2 {
        return Err(RouteError::TooFewPoints);
    }

    let mut dist = vec![0.0; clean.len()];
    for i in 1..clean.len() {
        dist[i] = dist[i - 1]
            + haversine(
                (clean[i - 1][0], clean[i - 1][1]),
                (clean[i][0], clean[i][1]),
            );
    }
    let length = dist[clean.len() - 1];
    if length < MIN_LENGTH_M {
        return Err(RouteError::TooShort);
    }
    if length > MAX_LENGTH_M {
        return Err(RouteError::TooLong);
    }

    // Resample every STEP_M by linear interpolation along the track.
    let count = (length / STEP_M + 1e-6).floor() as usize + 1;
    let (mut lat, mut lon, mut ele) = (Vec::new(), Vec::new(), Vec::new());
    let mut seg = 0;
    for k in 0..count {
        let d = k as f64 * STEP_M;
        while seg + 2 < clean.len() && dist[seg + 1] < d {
            seg += 1;
        }
        let span = dist[seg + 1] - dist[seg];
        let t = ((d - dist[seg]) / span).clamp(0.0, 1.0);
        let (a, b) = (clean[seg], clean[seg + 1]);
        lat.push(a[0] + (b[0] - a[0]) * t);
        lon.push(a[1] + (b[1] - a[1]) * t);
        ele.push(a[2] + (b[2] - a[2]) * t);
    }
    let ele = smooth(&ele, (HEIGHT_SMOOTH_M / STEP_M / 2.0).round() as usize);

    // Heading over +-20 m in local metres, unwrapped, then smoothed over 40 m.
    let cos0 = lat[0].to_radians().cos();
    let xy: Vec<(f64, f64)> = (0..count)
        .map(|i| {
            (
                (lon[i] - lon[0]).to_radians() * cos0 * EARTH_R,
                (lat[i] - lat[0]).to_radians() * EARTH_R,
            )
        })
        .collect();
    let reach = (HEADING_SPAN_M / STEP_M).round() as usize;
    let mut head: Vec<f64> = Vec::with_capacity(count);
    for i in 0..count {
        let (a, b) = (xy[i.saturating_sub(reach)], xy[(i + reach).min(count - 1)]);
        let mut h = (b.1 - a.1).atan2(b.0 - a.0);
        if let Some(&prev) = head.last() {
            let turns = ((prev - h) / std::f64::consts::TAU).round();
            h += turns * std::f64::consts::TAU;
        }
        head.push(h);
    }
    let safe_kmh = safe_speeds(&head);
    let head = smooth(&head, (HEADING_SMOOTH_M / STEP_M / 2.0).round() as usize);

    let mut gain = vec![0.0_f32; count];
    let mut total = 0.0_f64;
    for i in 1..count {
        total += (ele[i] - ele[i - 1]).max(0.0);
        gain[i] = total as f32;
    }

    let route = Route {
        step_m: STEP_M,
        lat,
        lon,
        ele: ele.iter().map(|&v| v as f32).collect(),
        head: head.iter().map(|&v| v as f32).collect(),
        safe_kmh,
        gain,
    };
    Ok((route, dropped))
}

/// Builds a route from local metres `[x east, y north, ele]` around 47 N / 11 E.
pub fn from_local(points: &[[f64; 3]]) -> Result<(Route, u32), RouteError> {
    let (lat0, lon0) = (47.0_f64, 11.0_f64);
    let geo: Vec<[f64; 3]> = points
        .iter()
        .map(|p| {
            [
                lat0 + (p[1] / EARTH_R).to_degrees(),
                lon0 + (p[0] / (EARTH_R * lat0.to_radians().cos())).to_degrees(),
                p[2],
            ]
        })
        .collect();
    build(&geo)
}

impl Route {
    pub fn length_m(&self) -> f64 {
        (self.ele.len().saturating_sub(1)) as f64 * self.step_m
    }

    /// The height profile as at most `max` evenly spaced whole metres, first and last point included.
    pub fn outline(&self, max: usize) -> Vec<f32> {
        let n = self.ele.len().min(max);
        (0..n).map(|i| self.ele[i * (self.ele.len() - 1) / (n - 1).max(1)].round()).collect()
    }

    fn lerp(&self, values: &[f32], d: f64) -> f64 {
        let pos = d.clamp(0.0, self.length_m()) / self.step_m;
        let i = (pos.floor() as usize).min(values.len() - 1);
        let j = (i + 1).min(values.len() - 1);
        let t = pos - i as f64;
        values[i] as f64 + (values[j] as f64 - values[i] as f64) * t
    }

    pub fn height_at(&self, d: f64) -> f64 {
        self.lerp(&self.ele, d)
    }

    /// Slope (rise over run) across 50 m centred on `d`.
    pub fn grade_at(&self, d: f64) -> f64 {
        let (a, b) = ((d - 25.0).max(0.0), (d + 25.0).min(self.length_m()));
        if b <= a {
            return 0.0;
        }
        (self.height_at(b) - self.height_at(a)) / (b - a)
    }

    #[cfg(test)]
    pub fn head_at(&self, d: f64) -> f64 {
        self.lerp(&self.head, d)
    }

    pub fn safe_kmh_at(&self, d: f64) -> f64 {
        self.lerp(&self.safe_kmh, d)
    }

    /// Total climbing (sum of ascents of the smoothed height) up to `d`.
    pub fn gain_until(&self, d: f64) -> f64 {
        self.lerp(&self.gain, d)
    }

    pub fn stats(&self) -> RouteStats {
        let max = self.ele.iter().copied().fold(f32::MIN, f32::max) as f64;
        let min = self.ele.iter().copied().fold(f32::MAX, f32::min) as f64;
        RouteStats {
            length_m: self.length_m(),
            gain_m: self.gain_until(self.length_m()),
            max_ele_m: max,
            min_ele_m: min,
        }
    }

    /// Heights every `step_m` along the route, for charts.
    pub fn profile(&self, step_m: f64) -> Vec<f32> {
        let n = (self.length_m() / step_m + 1e-6).floor() as usize + 1;
        (0..n)
            .map(|i| self.height_at(i as f64 * step_m) as f32)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outline_keeps_ends_and_limits_points() {
        let pts: Vec<[f64; 3]> = (0..=100).map(|i| [i as f64 * 10.0, 0.0, 200.0 + i as f64]).collect();
        let route = from_local(&pts).unwrap().0;
        let all = route.outline(200);
        assert_eq!(all.len(), route.ele.len());
        let short = route.outline(60);
        assert_eq!(short.len(), 60);
        assert_eq!((short[0], short[59]), (all[0], *all.last().unwrap()));
        assert!(short.windows(2).all(|w| w[0] <= w[1]), "{short:?}");
        assert!(short.iter().all(|h| h.fract() == 0.0));
    }

    const R: f64 = 6_371_000.0;

    fn gpx_of(body: &str) -> String {
        format!(
            r#"<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">{body}</gpx>"#
        )
    }

    fn trkpt(lat: f64, lon: f64, ele: f64) -> String {
        format!(r#"<trkpt lat="{lat}" lon="{lon}"><ele>{ele}</ele></trkpt>"#)
    }

    /// Straight line north, one point every `every` m, rising 1 %.
    fn line(len: f64, every: f64) -> Vec<[f64; 3]> {
        let n = (len / every).round() as usize;
        (0..=n)
            .map(|i| [0.0, i as f64 * every, 100.0 + 0.01 * i as f64 * every])
            .collect()
    }

    #[test]
    fn parses_trkpt_of_all_segments_in_order() {
        let xml = gpx_of(&format!(
            "<trk><trkseg>{}{}</trkseg><trkseg>{}</trkseg></trk>",
            trkpt(47.0, 11.0, 100.0),
            trkpt(47.001, 11.0, 101.0),
            trkpt(47.002, 11.0, 102.0)
        ));
        let pts = parse_gpx(&xml).unwrap();
        assert_eq!(
            pts,
            vec![
                [47.0, 11.0, 100.0],
                [47.001, 11.0, 101.0],
                [47.002, 11.0, 102.0]
            ]
        );
    }

    #[test]
    fn falls_back_to_rtept() {
        let xml = gpx_of(
            r#"<rte><rtept lat="47.0" lon="11.0"><ele>5</ele></rtept><rtept lat="47.1" lon="11.0"><ele>6</ele></rtept></rte>"#,
        );
        assert_eq!(parse_gpx(&xml).unwrap().len(), 2);
    }

    #[test]
    fn rejects_non_gpx() {
        assert_eq!(parse_gpx("hello"), Err(RouteError::NotGpx));
        let binary: String = (0u8..=127).map(char::from).collect();
        assert_eq!(parse_gpx(&binary), Err(RouteError::NotGpx));
        assert_eq!(parse_gpx("<kml><a/></kml>"), Err(RouteError::NotGpx));
    }

    #[test]
    fn rejects_without_elevation() {
        let xml = gpx_of(
            r#"<trk><trkseg><trkpt lat="47.0" lon="11.0"/><trkpt lat="47.1" lon="11.0"/></trkseg></trk>"#,
        );
        assert_eq!(parse_gpx(&xml), Err(RouteError::NoElevation));
    }

    #[test]
    fn rejects_too_large() {
        let xml = "x".repeat(10 * 1024 * 1024 + 1);
        assert_eq!(parse_gpx(&xml), Err(RouteError::TooLarge));
    }

    #[test]
    fn drops_zero_and_outlier_heights_and_duplicates() {
        let mut pts = line(1000.0, 20.0);
        pts.insert(10, [0.0, 195.0, 0.0]);
        pts.insert(30, [0.0, 595.0, 0.0]);
        pts.insert(45, [0.0, 895.0, 0.0]);
        let dup = pts[20];
        pts.insert(21, dup);
        let (route, dropped) = from_local(&pts).unwrap();
        assert_eq!(dropped, 4);
        assert!(route.ele.windows(2).all(|w| w[1] >= w[0]));
        let gain = route.stats().gain_m;
        assert!((9.0..=10.5).contains(&gain), "gain {gain}");
    }

    #[test]
    fn drops_height_far_from_neighbours() {
        let mut pts = line(1000.0, 20.0);
        pts[25][2] += 80.0;
        let (_, dropped) = from_local(&pts).unwrap();
        assert_eq!(dropped, 1);
    }

    #[test]
    fn resamples_every_10_m() {
        let (route, _) = from_local(&line(1000.0, 20.0)).unwrap();
        assert_eq!(route.ele.len(), 101);
        assert_eq!(route.lat.len(), 101);
        assert_eq!(route.head.len(), 101);
        assert_eq!(route.safe_kmh.len(), 101);
        assert!((route.length_m() - 1000.0).abs() <= 1.0);
    }

    #[test]
    fn smoothing_flattens_a_17_m_step() {
        let mut pts: Vec<[f64; 3]> = Vec::new();
        for i in 0..=100 {
            let y = i as f64 * 10.0;
            pts.push([0.0, y, if y < 500.0 { 23.0 } else { 40.0 }]);
        }
        let (route, _) = from_local(&pts).unwrap();
        let len = route.length_m();
        let steepest = (0..=(len as usize))
            .map(|d| route.grade_at(d as f64).abs())
            .fold(0.0, f64::max);
        assert!(steepest < 0.20, "steepest {steepest}");
        assert!(
            steepest > 0.05,
            "step must still be visible, got {steepest}"
        );
    }

    #[test]
    fn heading_is_continuous_through_a_hairpin() {
        let mut pts: Vec<[f64; 3]> = Vec::new();
        for i in 0..30 {
            pts.push([0.0, i as f64 * 10.0, 100.0]);
        }
        let r = 15.0;
        let steps = 20;
        for k in 0..=steps {
            let a = std::f64::consts::PI * k as f64 / steps as f64;
            pts.push([r - r * a.cos(), 300.0 + r * a.sin(), 100.0]);
        }
        for i in 1..=30 {
            pts.push([2.0 * r, 300.0 - i as f64 * 10.0, 100.0]);
        }
        let (route, _) = from_local(&pts).unwrap();
        let total = route.head.last().unwrap() - route.head.first().unwrap();
        assert!(
            (total.abs() - std::f32::consts::PI).abs() < 0.2,
            "total {total}"
        );
        let max_jump = route
            .head
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f32::max);
        // A 15 m radius turns 0.67 rad per sample; the 40 m smoothing leaves ~0.52.
        assert!(max_jump < 0.55, "jump {max_jump}");
        // Local frame is east/north: first leg points north = pi/2.
        assert!((route.head_at(0.0) - std::f64::consts::FRAC_PI_2).abs() < 0.05);
    }

    #[test]
    fn rejects_too_short_and_too_long() {
        assert_eq!(
            from_local(&line(150.0, 10.0)).err(),
            Some(RouteError::TooShort)
        );
        assert_eq!(
            from_local(&line(301_000.0, 500.0)).err(),
            Some(RouteError::TooLong)
        );
    }

    #[test]
    fn too_few_points() {
        assert_eq!(
            from_local(&[[0.0, 0.0, 10.0]]).err(),
            Some(RouteError::TooFewPoints)
        );
    }

    #[test]
    fn profile_every_50_m() {
        let (route, _) = from_local(&line(1000.0, 20.0)).unwrap();
        assert_eq!(route.profile(50.0).len(), 21);
    }

    #[test]
    fn interpolation_and_gain() {
        let (route, _) = from_local(&line(1000.0, 20.0)).unwrap();
        assert!((route.height_at(500.0) - 105.0).abs() < 0.05);
        assert!((route.height_at(-5.0) - route.height_at(0.0)).abs() < 1e-9);
        assert!((route.grade_at(500.0) - 0.01).abs() < 1e-3);
        assert!((route.gain_until(1e9) - route.stats().gain_m).abs() < 1e-6);
        assert!((route.gain_until(500.0) - 5.0).abs() < 0.2);
        assert_eq!(route.safe_kmh_at(300.0), 70.0);
    }

    #[test]
    fn drops_points_with_non_finite_coordinates() {
        let mut body: String = (0..=60)
            .map(|i| trkpt(47.0 + i as f64 * 0.0002, 11.0, 500.0 + i as f64 * 0.3))
            .collect();
        body.push_str(r#"<trkpt lat="nan" lon="11.0"><ele>500</ele></trkpt><trkpt lat="47.0" lon="inf"><ele>500</ele></trkpt>"#);
        let xml = gpx_of(&format!("<trk><trkseg>{body}</trkseg></trk>"));
        let (route, dropped) = build(&parse_gpx(&xml).unwrap()).unwrap();
        assert_eq!(dropped, 2);
        assert!(route.lat.iter().chain(&route.lon).all(|v| v.is_finite()));
    }
    #[test]
    fn cumulative_gain_matches_samples() {
        let (route, _) = from_local(&line(1000.0, 20.0)).unwrap();
        assert_eq!(route.gain.len(), route.ele.len());
        assert_eq!(route.gain[0], 0.0);
        assert!(route.gain.windows(2).all(|w| w[1] >= w[0]));
        assert!(
            (route.gain_until(505.0) - (route.gain[50] as f64 + route.gain[51] as f64) / 2.0).abs()
                < 1e-4
        );
    }
    #[test]
    fn parse_then_build_roundtrip() {
        let body: String = (0..=60)
            .map(|i| trkpt(47.0 + i as f64 * 0.0002, 11.0, 500.0 + i as f64 * 0.3))
            .collect();
        let xml = gpx_of(&format!("<trk><trkseg>{body}</trkseg></trk>"));
        let (route, dropped) = build(&parse_gpx(&xml).unwrap()).unwrap();
        assert_eq!(dropped, 0);
        assert!((route.length_m() - 60.0 * 0.0002 * R.to_radians()).abs() < 10.0);
    }

    /// Half circle of radius `r` between two straight legs of 300 m.
    fn hairpin(r: f64) -> Vec<[f64; 3]> {
        let mut pts: Vec<[f64; 3]> = Vec::new();
        for i in 0..30 {
            pts.push([0.0, i as f64 * 10.0, 100.0]);
        }
        let steps = 20;
        for k in 0..=steps {
            let a = std::f64::consts::PI * k as f64 / steps as f64;
            pts.push([r - r * a.cos(), 300.0 + r * a.sin(), 100.0]);
        }
        for i in 1..=30 {
            pts.push([2.0 * r, 300.0 - i as f64 * 10.0, 100.0]);
        }
        pts
    }

    #[test]
    fn straight_road_is_capped_at_70() {
        let (route, _) = from_local(&line(1000.0, 20.0)).unwrap();
        assert!(route.safe_kmh.iter().all(|&v| v == 70.0));
    }

    #[test]
    fn hairpin_r15_is_about_25_kmh() {
        let (route, _) = from_local(&hairpin(15.0)).unwrap();
        let min = route.safe_kmh.iter().copied().fold(f32::MAX, f32::min);
        assert!((20.0..=30.0).contains(&min), "min {min}");
    }

    #[test]
    fn wide_curve_r200_is_fast() {
        let r = 200.0;
        let pts: Vec<[f64; 3]> = (0..=60)
            .map(|k| {
                let a = k as f64 * 10.0 / r;
                [r - r * a.cos(), r * a.sin(), 100.0]
            })
            .collect();
        let (route, _) = from_local(&pts).unwrap();
        let min = route.safe_kmh.iter().copied().fold(f32::MAX, f32::min);
        assert!(min >= 69.0, "min {min}");
    }
}
