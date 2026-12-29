# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.10.1] - 2026-12-29

### Changed
- Background colours: Anthrazit, Steingrau, Schiefer, Tiefblau, Ozeanblau, Stahlblau and Kobalt are new, next to Schwarz, Graphit, Nachtblau and Hell. The service page lists them in groups.
- Default background: Nachtblau instead of Petrol, also for the start screen of the installed app.

### Removed
- Background colours Petrol, Tanne and Pflaume. A device that used one of them shows the default.

## [1.10.0] - 2026-12-29

### Added
- `GET /api/programs/shapes`: height profiles of all route programs with at most 60 points each, keyed by program id, for the small pictures in lists.
- Training selection: every program shows its shape, load steps for watt programs and the height profile for routes. Watt programs share one scale, so their heights can be compared.
- Training selection: the program of the rider's last ride is chosen already. A free ride shows the figures of the rider's earlier free rides.
- `tools/screenshots/selection.mjs`: behaviour checks of the training selection in WebKit; `stress.mjs` also covers many riders and programs.

### Changed
- Training selection: riders are chosen in a switch at the top. From 801 × 521 px the program list and the preview with „Training starten“ stand side by side; on smaller screens the preview comes from below and closes with a swipe, a tap beside it or Escape.
- Training selection: „Bearbeiten“ shows all riders in the place of the preview, with profile, chest strap, deleting and „Neue Person“.
- Page „Programme“: „Fahren“ opens the same preview.
- Long program names are hyphenated and shown in full.

## [1.9.0] - 2026-12-29

### Added
- Service page, tab „Darstellung“: background colour per device, seven sets (Petrol, Nachtblau, Tanne, Pflaume, Graphit, Schwarz, Hell), applied at once. `localStorage` `kettler.background`; missing, unknown or unreadable → Petrol.
- `themes.css`: all colours as CSS variables, one block `[data-theme]` per background, including chart series, load levels and the elevation grid. `theme-boot.js` (blocking script in the head) sets the stored background before the first paint. A web test checks every set for completeness and a text contrast of at least 4.5:1.
- Typeface Hanken Grotesk (SIL OFL 1.1), served by the server from `web/fonts/` with digits of equal width.
- `tools/screenshots/inventory.mjs`: lists every button, link, field and text of every screen and compares two versions of the user interface; `stress.mjs` runs per device format, background and web folder.

### Changed
- User interface: new look on all screens. Values stand without a box, filled surfaces mark what can be tapped. No function, label or route changed.
- Menu: a green dot in front of the name of the connected device.
- Training on phones: −, pause and + stay in one row while „Erholung messen“ is shown, which stands beside „Beenden“.
- Training on the iPad in landscape: the place of „Erholung messen“ stays free, so +, pause, − and „Beenden“ keep their position when it appears.
- Summary after a ride: „Erholung messen“ no longer sticks out on phones.

### Fixed
- Training on a phone in landscape: the curves had no height in Cockpit (chart now at least 176 px) and in „Verlauf groß“ (slimmer elevation strip).

## [1.8.7] - 2026-12-28

### Changed
- Menu: the top left shows the connected ergometer instead of a fixed „Kettler AX1“, from the reported id (`AX1S` → „Kettler AX1“, `SD4S0441` → „Kettler Ergoracer GT“, any other id as `Kettler <id>`). Without a connected device, or without the server, it reads „Kettler“.
- Page title, home screen title and web app manifest name are „Kettler“ (was „Kettler AX1“).

## [1.8.6] - 2026-11-09

### Fixed
- Device task: `CM` answered with `RUN` counts as PC mode like `ACK` (an Ergoracer GT answers `RUN` while a training runs); `ID` and `VE` follow, `CM` is no longer re-sent every cycle. The reply stays a received line in the traffic log. The function test confirms „CM bestätigt“ on `RUN` too (detail „nach n Versuch(en), Antwort RUN“).
- Function test, pause: stopping is detected by rpm falling at least 15 below the rpm at the instruction (or rpm 0, or a lost link), so a coasting flywheel that never reports 0 is graded; resuming by rpm rising 10 above the lowest rpm of the pause (or above 0 after a 0). New measured check „U/min in der Pause“; every status of the hold counts as a pause status. Without a fall the checks read „U/min fielen nicht“.

### Changed
- Function test, limits: raw probes are 20, 25, 27, 33, 400, 600, 650 W (was up to 450 W), then 100 W; warning „Gleich kommen kurz bis zu 650 Watt.“ The software's own clamp (`DeviceLimits`, max 400 W) is unchanged.

## [1.8.5] - 2026-11-09

### Added
- Function test on the service page (tab „Funktionstest“): a guided check of the connected device with step-by-step instructions on screen and optional extras (keypad, recovery). Steps: connect, software control, limits, override, pedal pause, [keypad, recovery], end. The result is a verdict per check (`passed`, `failed`, `measured`, `not_checked`) with a summary, plus a downloadable raw protocol log (UTC file name from device id and start time).
- `functest` (pure state machine, one module per step, embeds a real `Session`, abort at any time) and `functest_report` (`Outcome`, `Check`, `Report`, `summarize`, `ProtocolLog`, `log_file_name`).
- `DeviceHandle::handshake()`: a fresh CM/ID/VE exchange on demand.
- Schema v9: table `function_tests` (start, device id, firmware, app version, aborted, summary, report JSON, raw log); restore accepts `user_version` 1–9.
- REST: `POST /api/service/functest` (`{"extras": bool}`, 204; 409 while a ride or test is active), `POST /api/service/functest/abort` (204, also without a test), `GET /api/service/functests`, `GET /api/service/functests/{id}`, `GET /api/service/functests/{id}/log` (text attachment), `DELETE /api/service/functests/{id}`. Progress arrives in the `functest` field of the live view; `functest_done` carries the id of the stored test.

### Changed
- `RideManager` function test mode gives the test exclusive device control: no ride start, a database restore is refused (409) and no minimum power on connect during a test; handlebar keys go to the test; strap recovery is blocked; the raw device traffic is subscribed for the test and drained at the end; the finished test session becomes the trailing session.
- Service page: the tab bar scrolls horizontally on narrow screens.
- Shared `web/lib/wake-lock.js` (ride screen and function test tab): the screen stays awake while a test runs; the ride screen behaves as before.
- Function test: after „Grenzen“ the restore to 100 W is re-sent (at most 4 times) while the device still reports another target; `adjust_to` always sends its value; a cockpit recovery cut off by a test is reset and not stored for the previous ride; a single failed check reads „1 Prüfpunkt“.

## [1.8.4] - 2026-11-02

### Added
- Ride view „3D“ for routes (after „Karte“ in the view rotation): the OSM raster tiles tilted 76° onto 3D terrain (AWS Terrain Tiles, terrarium encoding, exaggeration 1.5, hillshade), sky and haze towards the horizon. The camera is heading-up: it points at the route 80 m ahead and turns smoothly; the dot sits in the lower third. The ridden part is a `line-gradient` stop by `line-progress`, the dot a fixed element, so a frame only moves the camera.
- Zoom step 1–5 for the 3D map in the view bar (MapLibre zoom 14–18 in whole levels, default 3 = 16), remembered per device (`kettler.map3d_zoom`). Own dragging, turning or zooming pauses the following for 10 s.
- MapLibre GL JS 4.7.1 vendored under `web/vendor/maplibre`, loaded on first use of the 3D view; without WebGL or the script the view shows „Karte nicht verfügbar“. The flat map stays on Leaflet.

## [1.8.3] - 2026-11-01

### Changed
- Rides reference their program by id (schema v8, `rides.program_id`, no foreign key), so renaming a program no longer detaches its rides from the history filter, the statistics filter and the ride count in the start dialog. The migration matches existing rides by program name (lowest id); rides without a match keep `NULL` and stay grouped by their snapshot name.
- Ride listings (`program_name`) return the program's current name while it exists, else the snapshot name; `program_json` stays the unchanged snapshot. `RideSummary` and the ride JSON gain `program_id`.
- `Db::delete_program` clears `program_id` of the program's rides in the same transaction, because SQLite reuses the id of the newest program and a new program must not inherit old rides.
- Program filter keys are `id:<program_id>` or the snapshot name for rides without a reference; a filter remembered by name from an earlier version falls back to all programs.

## [1.8.2] - 2026-11-01

### Fixed
- Training screen (rider selection): route programs show their length in km instead of the duration, which was always 0:00.

## [1.8.1] - 2026-11-01

### Fixed
- Training screen, tablet landscape: the pulse source ("Gurt · Ohr 135") sits in the top right of the pulse tile instead of on the tile's border, and the stat numbers are sized to the tile height.
- Training screen: a one-line title on tablets (ellipsis, full text as tooltip), so a long program or route name no longer shrinks the tiles; the segment name in the ring is cut at 18 characters.
- Profile and grid views: four-digit values (height, gain) are sized to fit their tile, also on phones.
- Comparison page on phones: fixed table columns, long names wrap instead of cutting the second ride off.
- Statistics and history filters on phones: rider and program selects share the line in equal halves.

### Added
- `tools/screenshots/stress.mjs`: layout test of every screen with the largest realistic values (power 400 W, pulse 199, 6 h, 187 km, 2650 m of climb, long names) on iPad 10 and iPhone 15, portrait and landscape; `tour.mjs` takes a picture of every screen for README images.
- `docs/video-story.md`: script for a video presentation.

## [1.8.0] - 2026-11-01

### Added
- Routes from GPX (issue #11): programs of a new kind `route`, created in the program editor from a GPX file (`POST /api/programs/route`, `{id?, name, difficulty_pct, curve_max_deg, gpx?}`; geometry via `GET /api/programs/{id}/track`). `src/route.rs` reads the file, drops height spikes, duplicates and non-finite points, resamples to a fixed step, smooths heights over 100 m, and derives heading, the safe curve speed and the cumulative gain; German `RouteError` texts, 300 km limit.
- Virtual bike in `src/drive.rs`: gears from 34/50 x 11-32 (ratios less than 4 % apart merged), speed from cadence x gear, power from rolling, slope (scaled by the difficulty on climbs) and drag, freewheel (minimum power) downhill, braking for curves from a 150 m look-ahead. UP/DOWN on the keypad shift gears; the difficulty (steps of 10 %) can be changed during the ride.
- `Session::with_route`: route mode with virtual distance, position `route_m` and `gear` per sample, route gain as the ride's elevation, continuation from standstill after a pause, power recomputed on resume.
- Schema v7: `programs.route`, `programs.track`, `rides.route_profile` (heights every 50 m, snapshot independent of the program), `samples.route_m`, `samples.gear`. Restore accepts `user_version` 1-7.
- Web: GPX upload and route preview in the program editor, ride screen for routes (gear, difficulty, speed, gradient, profile by distance), elevation grid with real route heights and curves, Leaflet map with OpenStreetMap tiles (Leaflet vendored under `web/vendor/leaflet`), history entries and detail for route rides with distance, climb and progress.
- Demo data: pass route "Demo-Pass" (about 15 km, 900 m of climbing, six hairpins) with a finished ride of Bob and an aborted one of Alice.

### Changed
- The device is polled every 500 ms (was 1 s); samples are still stored once per second.
- The simulator's cadence reacts to the load and ramps up slowly after a standstill.
- Drive stays engaged on small cadence dips on climbs instead of flickering to freewheel; the target is shown on route rides.

## [1.7.0] - 2026-10-31

### Added
- Ride view chosen per device: Cockpit, Verlauf groß, Profil and Höhengitter, selected in a view bar at the top of the ride screen and stored in `localStorage` (`kettler.ride_view`, default Cockpit). A tap on the chart or graphic cycles the view of this device only.
- Profil view: whole-program elevation profile on top, a window of one minute back and eight minutes ahead large with segment marks and a metre axis, a line „in 1:20: Intervall 170 W, 3:00“ / „Ende in 4:10“ (next segment with a higher target, searched to the end of the program) and value tiles. Pure logic in `web/lib/profile-view.js`, screen in `web/screens/ride-profile.js`.
- Höhengitter view: canvas wire-frame grid with the road coloured by load, camera tilting with the modelled slope, minute marks showing the ride time, a whole-program strip and big value tiles below. Fixed scale 1 s = 7 m, modelled height x 2. Drawing runs in `requestAnimationFrame` only while the view is visible and the picture still changes: it stops while paused and settled and when no new ride time arrives for longer than the 1.5 s the clock runs on; a resize draws once. The smoothed clock is re-anchored only when the ride time or phase changes (repeated frames in between are ignored), and a new anchor continues from the previous clock at its arrival time. Pure logic in `web/lib/grid-view.js`, screen in `web/screens/ride-grid.js`.
- Setting „Taste LINKS schaltet hier die Ansicht“ (keypad button in the view bar, `localStorage` `kettler.follow_left`, default on): a short LEFT press switches the view of the devices that follow it. The first receipt after connect, reload or reconnect never switches, and it only acts while the ride is shown. Pure logic in `web/lib/views.js`.
- `RideLive.flat_watts`: the rider's flat-road power, the reference for colouring by load (target watts below 1x blue, below 1.5x green, below 2x yellow, below 2.5x orange, above red). Watt programs show no percent figure.

### Changed
- The ride view is no longer held by the server. `LiveView.view_step` (u32, wrapping) counts short LEFT presses and replaces `chart_view`; each device decides whether to follow it.
- Speaker (cue mode, blinking red while iOS keeps sound locked) and wrench (service page) moved from the chart head into the view bar, so they show in all four views; view bar buttons at least 36 px high (44 px on tablets), slightly tighter on phones so everything fits in one line from 320 px.
- Pause hint in views without buttons: „Pausiert – Taste RECHTS zum Fortsetzen“ with a keypad, „Pausiert – ins Cockpit wechseln, dann „Weiter““ without.

### Removed
- `LiveView.chart_view`, the shared chart view in `RideManager` and the websocket command `toggle_view`.

## [1.6.6] - 2026-10-31

### Changed
- Service page, Zustand tab: the database size is shown as data / write-ahead log („0,6 / 4,1 MB“) instead of their sum, with a short note below the rows that the log stays at about 4 MB and only the data goes into the backup. `GET /api/service/status` reports `db.data_bytes` and `db.wal_bytes` instead of `db.size_bytes`; `bytesText` replaced by `dbSizeText` in `web/lib/service-format.js`.

## [1.6.5] - 2026-10-31

### Changed
- HTTP responses are gzip-compressed when the browser offers it (`Accept-Encoding`), via `tower-http`'s `CompressionLayer` on the whole router; answers below 1 KB and images stay uncompressed. The ride detail JSON of a 43-minute ride shrinks from 625 KB to 51 KB, `style.css` from 47 KB to 10 KB, the ride list from 3.4 KB to 0.7 KB. Websocket upgrades are unaffected. Test `responses_are_gzipped_when_the_browser_accepts_it`.

## [1.6.4] - 2026-10-30

### Added
- Program filter on Verlauf and Statistik: a dropdown „Alle Programme (n)“ followed by the programs the rider has ridden, with ride counts, most ridden first (rides without a program count as „Frei“). Statistik bars, tiles, the comparison with the previous period and the ride list only count the chosen program's rides; while a filter is active „x von n Fahrten“ is shown. The filter is stored in `localStorage` (`kettler.program_filter`) together with the rider id, shared by both pages, and falls back to all programs on a rider change or when no ride of the stored program is left. Pure helpers in `web/lib/program-filter.js` with unit tests; the dropdowns in `web/screens/ride-filter.js`.

### Changed
- Verlauf: the rider is chosen with a dropdown like on Statistik; the separate picker screen („Wessen Fahrten?“) and the „Person wechseln“ button are gone, without a stored rider the first one is shown. Changing the program filter clears the rides ticked for comparison.
- Phones (≤ 700 px): rider and program dropdowns share one line, the count wraps below.

## [1.6.3] - 2026-10-30

### Fixed
- Charts: on a short chart (phones) the watt and cadence axis labels no longer overlap. Labels that would collide with one already placed are hidden, from the top down so the label with the unit stays; the grid lines remain. Checked again on every size change of the chart (`ResizeObserver`), so rotating the phone or a wider window shows all labels again. Pure helper `labelsThatFit` in `web/lib/chart.js` with unit tests.

## [1.6.2] - 2026-10-30

### Changed
- Training screen on phones (≤ 700 px): the chart head uses two lines, keypad icon, ride time, speaker and wrench right-aligned on top, the program title with the legend toggles below at full width (instead of side by side, which wrapped the title into many narrow lines).

## [1.6.1] - 2026-10-30

### Changed
- Training screen: the keypad channel badge „Tasten“ in the chart head is replaced by an icon of the handlebar keypad (upright oval cut into four keys by a cross, each with an outward triangle; `web/lib/keypad-icon.js`), muted like the other head icons and sized like them (22 px, 44 px on tablets). Tooltip „Bedienteil am Lenker verbunden“.
- Service → Zustand: the row „Tasten“ is now „Bedienteil“ and shows the same icon while the keypad channel is connected. Still means “channel connected”, not that a keypad is plugged in.

## [1.6.0] - 2026-10-30

### Added
- Statistik page `#/stats` (#5, stage 1): one rider's sums of ride time, work (kJ, kcal below), distance and ride count per day, ISO week (Monday start) or calendar month. 30 / 12 / 12 bars with paging by a whole window, metric switch Zeit / kJ / km / Fahrten, current period green, tapped bar highlighted. Y-axis with up to four round grid lines per metric (h:mm, kJ, km, rides; unit on the top line); x-axis labels every 2nd day or week counted from today, every month. Below: the chosen period's tiles and its rides, each linking to the ride detail.
- Comparison with the previous period for weeks and months, absolute differences; a running period is compared up to the same weekday or day of month and time of day (day 31 against a shorter month: its whole length). No comparison for days.
- Only finished rides count, each fully to the local day it started; buckets are built from calendar fields so DST days are neither lost nor doubled. Computed in the browser (`web/lib/stats.js`, unit-tested) from `GET /api/rides`; no server or schema change. Unit and metric are remembered per device in localStorage. Titles and window labels name the year once it is not the current one.
- Rides opened from the Statistik page show under `#/stats/ride/<id>` (menu stays on Statistik); „Zurück zur Statistik“ (and deleting the ride) returns to the same unit, window and selected bar.
- README: Statistik feature and screenshot `docs/images/statistik.png`; `tools/screenshots` records it (week view of Bob).

### Removed
- The export placeholder in the menu („Export (Garmin/Strava) – kommt später“) and the disabled export button in the ride detail; „Statistik“ takes the menu slot. Export stays planned (#1, #2).

## [1.5.11] - 2026-10-30

### Fixed
- Training screen: a long program title in the chart head now wraps on the left while ride time, speaker and wrench stay top right; the line height fits the legend toggle buttons so a wrapped line does not overlap the one above.

## [1.5.10] - 2026-10-30

### Added
- Training screen: cues before segment changes in program rides (#9). At 10 s a German announcement via `speechSynthesis` („Noch 10 Sekunden, dann Erholung, 100 Watt“, ramps with their start watts, at the end „… dann geschafft“); where the power changes (and at the end) also beeps at 3, 2 and 1 s, the last one higher. No cues while paused or in free rides.
- Speaker button in the chart head cycling announcement + beeps / beeps only / off, remembered per device in localStorage and coloured by mode (green: both, blue: beeps only, grey: off). It blinks red while iOS keeps sound locked (after a reload or a start at the cockpit); a tap unlocks it. The start button of the program dialog unlocks sound as well.
- Beeps play from `<audio>` elements with generated WAV tones; on iOS, Web Audio turns silent after the second announcement while still reporting `running`. Web Audio remains for the button's lock state and until the elements are unlocked.
- README: cues feature; iOS mutes `speechSynthesis` in silent mode while the beeps still play.

### Changed
- Training screen on tablets (wider than 800 px): ride time, speaker and wrench icon at double size.

## [1.5.9] - 2026-10-30

### Added
- `CHANGELOG.md`; git tags and GitHub releases for every version since 1.0.0.

## [1.5.8] - 2026-10-30

No changes to the application (ideas moved to the issue tracker).

## [1.5.7] - 2026-10-30

### Added
- Training screen: wrench icon in the chart head opens the service page while riding (e.g. to check the chest strap).
- Service page: "Zurück zur Fahrt" button while a ride is running.

## [1.5.6] - 2026-10-29

### Added
- Hidden `demo-data` command: writes a demo database with two riders and four weeks of rides.
- Screenshot script (`tools/screenshots`) driving the server with the simulated ergometer and strap.

### Changed
- Simulator: cadence and pulse follow the load, also for the simulated strap; the simulated strap never equals the ear pulse.

## [1.5.5] - 2026-10-29

No changes to the application (public mirror tooling).

## [1.5.4] - 2026-10-29

No changes to the application (public mirror tooling).

## [1.5.3] - 2026-10-29

### Changed
- Licensed under MIT.

## [1.5.2] - 2026-10-29

### Added
- Chest strap: the reason a connect failed is shown in the strap tab, the log and the Live trace.

## [1.5.1] - 2026-10-29

### Added
- Chest strap over Bluetooth (heart rate measurement characteristic) with a BlueZ backend and a simulated strap (`KETTLER_BLUETOOTH`).
- Strap per rider, pulse source shown on the training screen, strap pulse stored per sample.
- Recovery measurement with the strap on the server's own 60 s clock; the ride stays paused meanwhile.
- Service page tab "Brustgurt": scan, register and connect straps; Bluetooth state in the service status.
- `deploy/compose.bluetooth.yaml` and the AppArmor profile `kettler-bluez` (D-Bus access to BlueZ only).
- Service page in the menu (wrench on the right, tab on phones).

### Changed
- Database schema v6: straps, strap per person, strap pulse per sample, recovery source.

## [1.4.1] - 2026-10-27

### Added
- Start preview: program chart with axis labels, elevation, program stats and the rider's history with that program.

## [1.4.0] - 2026-10-27

### Added
- Service page tabs "Zustand" (device, firmware via `VE`, USB adapter, database, server) and "Live" (raw device traffic and modem lines over `/ws/service`).

## [1.3.0] - 2026-10-27

### Added
- Service page with database backup download and restore (SQLite backup API).
- Restore checks the schema and references and replaces data only; all open clients reload afterwards (`data_epoch`).

## [1.2.2] - 2026-10-26

### Added
- `deploy/compose.serial.yaml` for a USB serial adapter in the Docker host.

## [1.2.1] - 2026-10-26

### Changed
- CI: GitHub Actions on Node 24, pinned by commit SHA, updated by Dependabot.

## [1.2.0] - 2026-10-26

### Added
- Elevation profile modelled from power, with "Hm bergauf" and a preview from the program.
- Rider profile with weight and flat power.

### Changed
- Database schema v5: rider weight and flat power, elevation snapshot per ride.

## [1.1.2] - 2026-10-26

### Fixed
- Keypad: the DOWN key is powered via RTS; raw modem lines are logged.

## [1.1.1] - 2026-10-26

### Fixed
- Keypad: DTR is set after the async reopen on Windows, so the keypad gets power.

## [1.1.0] - 2026-10-26

### Added
- Handlebar keypad on the Y cable controls the ride (power, pause, stop, large view), read from the RS232 modem lines directly or through the bridge's second TCP port (`KETTLER_KEYS`).
- Large chart view, switched by a tap on the chart or by the keypad.
- Rename persons.

## [1.0.3] - 2026-10-25

### Fixed
- Phones: stat and summary values fit their tiles.

## [1.0.2] - 2026-10-25

### Added
- Recovery measurements are stored with the ride and marked in the charts; result shown as fitness grade F1–F6.

## [1.0.1] - 2026-10-25

### Added
- Cadence in history, summary, comparison and charts (database schema v3 with backfill).

### Fixed
- The cockpit's recovery measurement no longer drops the connection.

## [1.0.0] - 2026-10-25

First release.

### Added
- Training server for the Kettler AX1: serial or TCP bridge connection, training session state machine with auto-pause, power control.
- Programs with templates, editor and validation; free ride.
- Ride history with comparison; delete persons and rides.
- Web app for iPad and iPhone: rider selection, training screen, chart with grid and scrub crosshair, work in kJ and kcal.
- SQLite storage, HTTP API and websocket, host allowlist and origin check.
- Version with git commit in the UI and `GET /api/version`.
- Docker image on GHCR and compose file.

[Unreleased]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.11...HEAD
[1.5.11]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.10...v1.5.11
[1.5.10]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.9...v1.5.10
[1.5.9]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.8...v1.5.9
[1.5.8]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.7...v1.5.8
[1.5.7]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.6...v1.5.7
[1.5.6]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.5...v1.5.6
[1.5.5]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.4...v1.5.5
[1.5.4]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.3...v1.5.4
[1.5.3]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.2...v1.5.3
[1.5.2]: https://github.com/bnitsche/kettler-ax1/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/bnitsche/kettler-ax1/compare/v1.4.1...v1.5.1
[1.4.1]: https://github.com/bnitsche/kettler-ax1/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/bnitsche/kettler-ax1/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/bnitsche/kettler-ax1/compare/v1.2.2...v1.3.0
[1.2.2]: https://github.com/bnitsche/kettler-ax1/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/bnitsche/kettler-ax1/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/bnitsche/kettler-ax1/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/bnitsche/kettler-ax1/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/bnitsche/kettler-ax1/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/bnitsche/kettler-ax1/compare/v1.0.3...v1.1.0
[1.0.3]: https://github.com/bnitsche/kettler-ax1/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/bnitsche/kettler-ax1/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/bnitsche/kettler-ax1/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/bnitsche/kettler-ax1/releases/tag/v1.0.0
