import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.join(ROOT_DIR, 'app');

const IMPORT_RE = /^\s*import\s+[\s\S]*?\s+from\s+['"]([^'"]+)['"];?\s*$/gm;
const EXPORT_DECL_RE = /^export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm;
const EXPORT_LIST_RE = /^\s*export\s*\{[^}]*\};?\s*$/gm;

function collectModules(entryPath) {
  const ordered = [];
  const visited = new Set();
  const visiting = new Set();

  function visit(filePath) {
    const absPath = path.resolve(filePath);
    if (visited.has(absPath)) return;
    if (visiting.has(absPath)) {
      throw new Error(`Circular dependency detected at ${absPath}`);
    }
    visiting.add(absPath);

    const source = fs.readFileSync(absPath, 'utf8');
    for (const match of source.matchAll(IMPORT_RE)) {
      const specifier = match[1];
      if (specifier.startsWith('.')) {
        const depPath = path.resolve(path.dirname(absPath), specifier);
        visit(depPath);
      }
    }

    visiting.delete(absPath);
    visited.add(absPath);
    ordered.push({ absPath, source });
  }

  visit(entryPath);
  return ordered;
}

function bundleModules(entryPath) {
  const modules = collectModules(entryPath);
  const externalImports = new Set();
  const bodies = [];

  for (const mod of modules) {
    const relName = path.relative(APP_DIR, mod.absPath);
    const cleaned = mod.source
      .replace(IMPORT_RE, (fullMatch, specifier) => {
        if (!specifier.startsWith('.')) {
          externalImports.add(fullMatch.trim());
        }
        return '';
      })
      .replace(EXPORT_DECL_RE, '')
      .replace(EXPORT_LIST_RE, '')
      .trim();

    bodies.push(`// === ${relName} ===\n${cleaned}`);
  }

  const importsBlock = Array.from(externalImports).join('\n');
  return `${importsBlock}\n\n${bodies.join('\n\n')}`;
}

function indentBlock(text, spaces) {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line) => (line.length > 0 ? `${pad}${line}` : ''))
    .join('\n');
}

function buildHtml({ version, outFile, toStdout }) {
  const templatePath = path.join(APP_DIR, 'index.html');
  let html = fs.readFileSync(templatePath, 'utf8');

  const scriptTagRe = /([ \t]*)<script\s+type="module"\s+src="(\.[^"]+)"\s*><\/script>/;
  const match = html.match(scriptTagRe);
  if (!match) {
    throw new Error('Could not find local <script type="module" src="./..."> tag in app/index.html');
  }

  const baseIndent = match[1].length;
  const entryPath = path.resolve(APP_DIR, match[2]);
  const bundledJs = bundleModules(entryPath);
  const indentedJs = indentBlock(bundledJs, baseIndent + 2);
  const replacement = `${match[1]}<script type="module">\n${indentedJs}\n${match[1]}</script>`;

  html = html.replace(scriptTagRe, () => replacement);

  if (version) {
    if (/^<!--\s*VERSION:.*?-->/m.test(html)) {
      html = html.replace(/^<!--\s*VERSION:.*?-->/m, `<!-- VERSION: ${version} -->`);
    } else {
      html = `<!-- VERSION: ${version} -->\n${html}`;
    }
  }

  if (toStdout) {
    process.stdout.write(html);
    return;
  }

  const targetPath = outFile
    ? path.resolve(ROOT_DIR, outFile)
    : path.join(ROOT_DIR, 'snapshots', `${version}.html`);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, html, 'utf8');
  console.log(`Built ${path.relative(ROOT_DIR, targetPath)} (${html.split('\n').length} lines)`);

  const snapshotsDir = path.join(ROOT_DIR, 'snapshots');
  if (path.dirname(targetPath) === snapshotsDir && path.basename(targetPath) !== 'latest.html') {
    const latestPath = path.join(snapshotsDir, 'latest.html');
    const targetName = path.basename(targetPath);
    fs.rmSync(latestPath, { force: true });
    fs.symlinkSync(targetName, latestPath);
    console.log(`Updated snapshots/latest.html -> ${targetName}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const toStdout = args.includes('--stdout');
  const positional = args.filter((arg) => !arg.startsWith('--'));

  if (positional.length === 0) {
    console.error('Usage: node build.mjs <version> [outFile] [--stdout]');
    console.error('Example: node build.mjs v0.5.5');
    process.exit(1);
  }

  const [version, outFile] = positional;
  buildHtml({ version, outFile, toStdout });
}

main();
