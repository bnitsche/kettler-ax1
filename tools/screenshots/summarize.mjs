// Groups the problems of every stress-out/*/report.json by kind, so that the same finding in many states shows once.
// Usage: node summarize.mjs [<substring of the run folder>]
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const out = new URL('./stress-out/', import.meta.url);
const groups = new Map();
for (const run of readdirSync(out)) {
  const file = new URL(`${run}/report.json`, out);
  if (!existsSync(file) || !run.includes(process.argv[2] ?? '')) continue;
  for (const r of JSON.parse(readFileSync(file))) for (const p of r.problems) {
    const key = p.replace(/\[[^\]]*\]/g, '').replace(/\d+/g, 'N');
    const g = groups.get(key) ?? { n: 0, where: new Set(), example: `${r.state}: ${p}` };
    g.n++;
    g.where.add(run);
    groups.set(key, g);
  }
}
for (const g of [...groups.values()].sort((a, b) => b.n - a.n)) console.log(`${String(g.n).padStart(4)}x [${[...g.where].join(',')}] ${g.example}`);
