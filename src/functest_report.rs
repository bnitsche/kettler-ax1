//! Verdict, summary and raw protocol text of the guided device function test.
//! Pure: no I/O, no clock. All times are written in UTC.

use crate::monitor::TraceKind;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Passed,
    Failed,
    Measured,
    NotChecked,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Check {
    pub group: String,
    pub label: String,
    pub outcome: Outcome,
    pub detail: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Report {
    pub summary: String,
    pub aborted: bool,
    pub checks: Vec<Check>,
}

const SOFTWARE_GROUP: &str = "Software steuert";

pub fn summarize(checks: &[Check], aborted: bool) -> String {
    let mut out = String::new();
    if aborted {
        out.push_str("Abgebrochen. ");
    }
    let failed: Vec<&Check> = checks.iter().filter(|c| c.outcome == Outcome::Failed).collect();
    if failed.is_empty() {
        out.push_str("Alle bewerteten Prüfpunkte bestanden.");
        let n = checks.iter().filter(|c| c.outcome == Outcome::NotChecked).count();
        if n > 0 {
            out.push_str(&format!(" {n} nicht geprüft."));
        }
        return out;
    }
    // Only graded (Passed/Failed) checks of the software group count; Measured ones are excluded.
    let graded: Vec<&Check> = checks
        .iter()
        .filter(|c| {
            c.group == SOFTWARE_GROUP && matches!(c.outcome, Outcome::Passed | Outcome::Failed)
        })
        .collect();
    let k = graded.iter().filter(|c| c.outcome == Outcome::Failed).count();
    if k > 0 {
        out.push_str(&format!(
            "Software-Steuerung funktioniert nicht zuverlässig: {k} von {} Wattwerten kamen nicht rechtzeitig an.",
            graded.len()
        ));
    } else {
        let labels: Vec<&str> = failed.iter().map(|c| c.label.as_str()).collect();
        let noun = if failed.len() == 1 { "Prüfpunkt" } else { "Prüfpunkte" };
        out.push_str(&format!(
            "{} {noun} nicht bestanden: {}.",
            failed.len(),
            labels.join(", ")
        ));
    }
    out
}

pub struct LogHeader {
    pub app_version: String,
    pub started_unix_ms: i64,
    pub connection: String,
    pub device_id: Option<String>,
    pub firmware: Option<String>,
    pub extras: bool,
}

#[derive(Default)]
pub struct ProtocolLog {
    lines: Vec<String>,
}

impl ProtocolLog {
    pub fn new() -> Self {
        Self::default()
    }

    fn push(&mut self, rel_ms: i64, tag: &str, text: &str) {
        self.lines.push(format!("{rel_ms:>8} {tag} {text}"));
    }

    pub fn trace(&mut self, rel_ms: i64, kind: &TraceKind, text: &str) {
        let tag = match kind {
            TraceKind::Sent => "->",
            TraceKind::Received => "<-",
            TraceKind::Discarded => "xx",
            TraceKind::Timeout => "!!",
            TraceKind::Key => "kk",
            TraceKind::Link => "==",
        };
        self.push(rel_ms, tag, text);
    }

    /// Step marks and instructions.
    pub fn mark(&mut self, rel_ms: i64, text: &str) {
        self.push(rel_ms, "##", text);
    }

    pub fn gap(&mut self, rel_ms: i64, missed: u64) {
        self.push(rel_ms, "??", &format!("{missed} Einträge verloren"));
    }

    pub fn render(&self, header: &LogHeader, report: &Report) -> String {
        let mut out = String::new();
        out.push_str("Kettler Funktionstest\n");
        out.push_str(&format!("App-Version: {}\n", header.app_version));
        out.push_str(&format!("Start: {} UTC\n", format_utc(header.started_unix_ms)));
        out.push_str(&format!("Verbindung: {}\n", header.connection));
        out.push_str(&format!(
            "Gerät: {}, Firmware {}\n",
            header.device_id.as_deref().unwrap_or("unbekannt"),
            header.firmware.as_deref().unwrap_or("unbekannt")
        ));
        out.push_str(&format!(
            "Zusatzprüfungen: {}\n\n",
            if header.extras { "ja" } else { "nein" }
        ));
        for l in &self.lines {
            out.push_str(l);
            out.push('\n');
        }
        out.push_str(&format!("\nErgebnis: {}\n", report.summary));
        for c in &report.checks {
            let tag = match c.outcome {
                Outcome::Passed => "[OK]",
                Outcome::Failed => "[FEHLER]",
                Outcome::Measured => "[MESS]",
                Outcome::NotChecked => "[--]",
            };
            out.push_str(&format!("{tag} {}: {}: {}\n", c.group, c.label, c.detail));
        }
        out
    }
}

/// Days since 1970-01-01 to (year, month, day), proleptic Gregorian.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn format_utc(unix_ms: i64) -> String {
    let secs = unix_ms.div_euclid(1000);
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let s = secs.rem_euclid(86_400);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}", s / 3600, s % 3600 / 60, s % 60)
}

/// `funktionstest-<ID or unbekannt>-YYYYMMDD-HHMM.txt`, UTC.
pub fn log_file_name(device_id: Option<&str>, started_unix_ms: i64) -> String {
    let id: String = device_id
        .map(|s| {
            s.chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                .collect()
        })
        .filter(|s: &String| !s.is_empty())
        .unwrap_or_else(|| "unbekannt".to_string());
    let stamp = format_utc(started_unix_ms).replace(['-', ':'], "").replace(' ', "-");
    let stamp = &stamp[..13]; // drop the seconds
    format!("funktionstest-{id}-{stamp}.txt")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chk(group: &str, label: &str, outcome: Outcome) -> Check {
        Check { group: group.into(), label: label.into(), outcome, detail: "kam nicht an".into() }
    }

    #[test]
    fn summary_all_passed() {
        let c = vec![chk("A", "x", Outcome::Passed), chk("A", "y", Outcome::Measured)];
        assert_eq!(summarize(&c, false), "Alle bewerteten Prüfpunkte bestanden.");
    }

    #[test]
    fn summary_counts_not_checked() {
        let c = vec![chk("A", "x", Outcome::NotChecked), chk("A", "y", Outcome::NotChecked)];
        assert_eq!(
            summarize(&c, false),
            "Alle bewerteten Prüfpunkte bestanden. 2 nicht geprüft."
        );
    }

    #[test]
    fn summary_names_failed_jumps() {
        let mut c: Vec<Check> = (0..5)
            .map(|i| {
                let o = if i < 2 { Outcome::Failed } else { Outcome::Passed };
                chk("Software steuert", &format!("{i}"), o)
            })
            .collect();
        c.push(chk("Software steuert", "Ist-Watt bei 100 W", Outcome::Measured));
        assert_eq!(
            summarize(&c, false),
            "Software-Steuerung funktioniert nicht zuverlässig: 2 von 5 Wattwerten kamen nicht rechtzeitig an."
        );
    }

    #[test]
    fn summary_lists_other_failures() {
        let c = vec![chk("A", "x", Outcome::Failed), chk("B", "y", Outcome::Failed)];
        assert_eq!(summarize(&c, false), "2 Prüfpunkte nicht bestanden: x, y.");
    }

    #[test]
    fn summary_single_failure_is_singular() {
        let c = vec![chk("A", "x", Outcome::Failed), chk("B", "y", Outcome::Passed)];
        assert_eq!(summarize(&c, false), "1 Prüfpunkt nicht bestanden: x.");
    }

    #[test]
    fn summary_aborted_prefix() {
        assert_eq!(
            summarize(&[], true),
            "Abgebrochen. Alle bewerteten Prüfpunkte bestanden."
        );
    }

    #[test]
    fn trace_lines_use_tags() {
        let mut l = ProtocolLog::new();
        l.trace(1234, &TraceKind::Sent, "PW 100");
        assert_eq!(l.lines[0], "    1234 -> PW 100");
    }

    #[test]
    fn gap_line_is_rendered() {
        let mut l = ProtocolLog::new();
        l.gap(500, 7);
        assert_eq!(l.lines[0], "     500 ?? 7 Einträge verloren");
    }

    fn header() -> LogHeader {
        LogHeader {
            app_version: "1.8.5".into(),
            started_unix_ms: 1_700_000_000_000,
            connection: "COM3".into(),
            device_id: Some("AX1S".into()),
            firmware: Some("018".into()),
            extras: false,
        }
    }

    #[test]
    fn render_has_header_and_result() {
        let mut l = ProtocolLog::new();
        l.mark(0, "Start");
        let checks = vec![chk("Software steuert", "150 W", Outcome::Failed)];
        let report = Report { summary: summarize(&checks, false), aborted: false, checks };
        let text = l.render(&header(), &report);
        assert!(text.starts_with("Kettler Funktionstest\n"));
        assert!(text.contains("Start: 2023-11-14 22:13:20 UTC"));
        assert!(text.contains("Gerät: AX1S, Firmware 018"));
        assert!(text.contains("Zusatzprüfungen: nein"));
        assert!(text.contains("       0 ## Start
"));
        assert!(text.contains("Ergebnis: "));
        assert!(text.contains("[FEHLER] Software steuert: 150 W: kam nicht an"));
    }

    #[test]
    fn file_name_falls_back_to_unbekannt() {
        let n = log_file_name(None, 1_700_000_000_000);
        assert!(n.starts_with("funktionstest-unbekannt-"));
        assert!(n.ends_with(".txt"));
        assert_eq!(n, "funktionstest-unbekannt-20231114-2213.txt");
    }
}
