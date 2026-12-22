import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function collectJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) out.push(full);
  }
  return out;
}

const filesToCheck = [
  path.join(rootDir, 'build.mjs'),
  ...collectJsFiles(path.join(rootDir, 'app')),
  ...collectJsFiles(path.join(rootDir, 'checks'))
];

for (const file of filesToCheck) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}
console.log(`[PASS] Syntax check OK across ${filesToCheck.length} JS/MJS modules`);

// Verify single-file bundle output parses cleanly as ESM (catches top-level name collisions)
const indexHtml = fs.readFileSync(path.join(rootDir, 'app', 'index.html'), 'utf8');
const verMatch = indexHtml.match(/<!--\s*VERSION:\s*([^\s]+)\s*-->/);
const version = verMatch ? verMatch[1] : 'v0.0.0-check';

const bundledHtml = execFileSync(process.execPath, [path.join(rootDir, 'build.mjs'), version, '--stdout'], {
  cwd: rootDir,
  encoding: 'utf8',
  maxBuffer: 20 * 1024 * 1024
});

const scriptMatch = bundledHtml.match(/<script type="module">([\s\S]*?)<\/script>/);
if (!scriptMatch) {
  console.error('[FAIL] No <script type="module"> block found in build.mjs output');
  process.exit(1);
}

const tmpFile = path.join(os.tmpdir(), `bailon_bundle_check_${process.pid}.mjs`);
try {
  fs.writeFileSync(tmpFile, scriptMatch[1], 'utf8');
  execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'inherit' });
} finally {
  if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
}

console.log(`[PASS] Single-file bundle (${version}) syntax OK (${bundledHtml.length} bytes)`);
