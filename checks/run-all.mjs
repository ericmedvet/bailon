import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const SUITES = [
  { name: 'Syntax & Single-File Bundle', script: 'check-syntax-bundle.mjs' },
  { name: 'Finite Values (NaN/Inf)',     script: 'check-finite.mjs' },
  { name: 'Ground Clearance',            script: 'check-ground.mjs' },
  { name: 'Ball-Mannequin Penetration',  script: 'check-ball-penetration.mjs' },
  { name: 'Arm-Hip Self-Penetration',    script: 'check-arm-hip.mjs' },
  { name: 'Gameplay, Goals & AI Units',  script: 'check-gameplay-ai.mjs' }
];

let failed = 0;
const summary = [];

for (const suite of SUITES) {
  const fullPath = path.join(__dirname, suite.script);
  const t0 = performance.now();
  console.log(`\n=== ${suite.name} (${suite.script}) ===`);
  try {
    execFileSync(process.execPath, [fullPath], { cwd: rootDir, stdio: 'inherit' });
    const ms = Math.round(performance.now() - t0);
    summary.push({ ...suite, ok: true, ms });
  } catch {
    const ms = Math.round(performance.now() - t0);
    summary.push({ ...suite, ok: false, ms });
    failed++;
  }
}

console.log('\n================ CHECK SUMMARY ================');
for (const row of summary) {
  const tag = row.ok ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${row.name.padEnd(30)} (${row.ms} ms)`);
}
console.log('===============================================');

if (failed > 0) {
  console.error(`\n${failed}/${SUITES.length} verification suites failed.`);
  process.exit(1);
}
console.log(`\nAll ${SUITES.length}/${SUITES.length} verification suites passed.`);
