// Compiles main.bicep and stores the result, with the sources, for the planner. Run after changing any template:
//   BICEP=/path/to/bicep node scripts/build-template.mjs          (add --check to only verify it is current)
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const out = fileURLToPath(new URL('../public/data/template.json', import.meta.url));
const compiled = JSON.parse(execFileSync(process.env.BICEP || 'bicep', ['build', `${root}main.bicep`, '--stdout'], { encoding: 'utf8' }));

// The compiler hash differs between releases, and the order of dependsOn differs between runs.
// The planner uses neither.
const strip = v => {
  if (Array.isArray(v)) return v.map(strip);
  if (v === null || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => k !== '_generator' && k !== 'dependsOn').map(([k, x]) => [k, strip(x)]).filter(([k, x]) => !(k === 'metadata' && !Object.keys(x).length)));
};
const sources = Object.fromEntries(['main.bicep', 'network/vnet.bicep', 'compute/vm.bicep', 'storage/storage.bicep', 'monitoring/monitor.bicep']
  .map(f => [f, readFileSync(root + f, 'utf8').replace(/\r\n/g, '\n')]));
const text = JSON.stringify({ template: strip(compiled), sources }) + '\n';

if (process.argv.includes('--check')) {
  if (readFileSync(out, 'utf8').replace(/\r\n/g, '\n') !== text) { console.error('web/public/data/template.json is out of date. Run scripts/build-template.mjs.'); process.exit(1); }
  console.log('template.json matches the templates');
} else {
  writeFileSync(out, text);
  console.log(`wrote ${out}`);
}
