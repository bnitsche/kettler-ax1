# Screenshots

Takes the README screenshots in `docs/images/` from a demo database (Bob and Alice) and the simulated ergometer and chest strap.

Requirements: Rust (cargo) and Node 24.

```sh
cd tools/screenshots
npm install
npx playwright install webkit
npm run shots
```

The script builds the server (`cargo build --release`), writes a demo database to `demo/` (`kettler demo-data`), starts the server with `KETTLER_DEVICE=sim://` and `KETTLER_BLUETOOTH=sim` on a free local port, and drives it with WebKit at iPad (1180 × 820) and iPhone (390 × 844) size. The title image waits until the program „Pyramide“ is halfway through, so a run takes about 15 minutes. Afterwards the server is stopped and `demo/` is removed, also when the run fails or is interrupted.

The device picture in the README, `docs/images/system.svg`, is drawn by hand; edit it directly.

## Checking a change of the user interface

These tools need a built server (`cargo build`), work on their own demo databases and stop everything they start.

- `node stress.mjs [--device=ipad-quer] [--theme=hell]` opens every screen with the largest realistic values and reports text that overlaps, sticks out or makes the page scroll sideways. Runs per format can go in parallel; `node summarize.mjs` groups the findings of all runs. Screenshots are in `stress-out/`.
- `node selection.mjs [--shots=<folder>]` checks the behaviour of the training selection: choosing, preview and sheet, editing riders, fast taps, turning the device, failed requests.
- `node inventory.mjs --out=new.json` lists every button, link, field and text of every screen. `node inventory.mjs --compare=old.json,new.json` reports what is missing, no longer shown, or smaller than before. The old list comes from an older version of `web/`:

  ```sh
  git archive v1.8.7 web | tar -x -C <folder>
  node inventory.mjs --web=<folder>/web --out=old.json
  ```
