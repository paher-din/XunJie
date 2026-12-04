// Agent-facing text is every Markdown file an agent is expected to read as
// instruction. The scope lives here once so the audit report and the CI gate
// can never disagree about what counts.
//
// `--inventory` prints the measured report (bytes, code share, reachability).
// Without it the script is a gate: it fails on claims a machine can falsify,
// which is how prose that restates the tree stops being prose.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const display = (root, file) => relative(root, file).split(sep).join('/');

// Dated research notes and probe reports under docs/ are a record of decisions
// already made, not instruction an agent loads. They stay in the repo and out of
// the gate. Skill reference files are live instruction and stay in scope.
const ARCHIVE = /^docs\/(?:.*\/)?references\//;

// Third-party skill text describes its own conventions, not this tree, so the
// gate never reads it. Provenance is history, not derivable from the files:
// these arrived in one bulk import (skills/LICENSE-mattpocock-skills.txt), from
// emilkowalski's skill set, or from the shadcn / impeccable / Phoenix vendors.
const VENDORED = /^(skills\/(?:ask-matt|code-review|codebase-design|diagnosing-bugs|domain-modeling|fix-layout-shift|grill-me|grill-with-docs|grilling|handoff|implement|implement-spec|improve-codebase-architecture|pr|prototype|research|retro|setup-matt-pocock-skills|tdd|teach|to-questionnaire|to-spec|to-tickets|triage|wait-what|wayfinder|wizard|writing-for-agents)\/|\.agents\/skills\/(?:shadcn|impeccable|phoenix-[\w-]+)\/)/;

export function agentTextCategory(path) {
  if (ARCHIVE.test(path)) return null;
  if (path === 'AGENTS.md') return 'root-instructions';
  if (/^(README|CONTEXT|DESIGN|PRODUCT|GLOSSARY)\.md$/.test(path)) return 'root-context';
  if (/^\.cursorrules$|^\.cursor\/rules\/|^\.github\/copilot-instructions\.md$/.test(path)) return 'rule';
  if (/^(skills|\.agents\/skills)\/.*\.md$/.test(path)) return 'skill';
  if (/^(apps|packages|tools)\/[^/]+\/(README|IMPORT_SOURCE)\.md$/.test(path)) return 'package-readme';
  if (/^docs\/.*\.md$/.test(path)) return 'architecture-spec';
  return null;
}

export function discoverText(root) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  }).split('\0').filter(Boolean);
  const tracked = new Set(execFileSync('git', ['ls-files', '-z'], {
    cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  }).split('\0').filter(Boolean));
  return files
    .map(path => ({ path, category: agentTextCategory(path), tracked: tracked.has(path) }))
    .filter(entry => entry.category)
    .sort((a, b) => a.path.localeCompare(b.path));
}

// A repo path claim is only checked when it is unambiguous: a known top-level
// directory, a file extension, and no glob or placeholder syntax. Everything
// else in a doc is prose or an example, and the gate stays out of it.
const PATH_CLAIM = /(?<![\w`/.@])((?:apps|packages|tools|scripts|docs|skills|components|\.agents|\.github|\.cursor)\/[\w./@-]*\.[a-z]{1,6})(?=$|[\s`),;:]|:\d)/g;
const NPM_SCRIPT = /\bnpm run ([\w:.-]+)(?: +-w +(@?[\w./-]+))?/g;
const NPM_BUILTIN = /\bnpm (start|test)(?: +-w +(@?[\w./-]+))?/g;

export function extractClaims(source) {
  const paths = new Map();
  for (const [, raw] of source.matchAll(PATH_CLAIM)) {
    const path = raw.replace(/[.,;:]+$/, '');
    if (/[*{}<>]|^\.{2}|\/\.{2}/.test(path)) continue;
    // Build output does not exist in a clean checkout, so prose cannot falsify
    // it there. The producer that writes the file is checked by the build.
    if (/(?:^|\/)dist\//.test(path)) continue;
    paths.set(path, (paths.get(path) ?? 0) + 1);
  }
  const scripts = new Map();
  for (const [pattern, isRun] of [[NPM_SCRIPT, true], [NPM_BUILTIN, false]]) {
    for (const [, script, workspace] of source.matchAll(pattern)) {
      if (script.startsWith('-')) continue; // `npm run --silent x` passes a flag, not a script.
      const key = workspace ? `${script} -w ${workspace}` : script;
      scripts.set(key, (scripts.get(key) ?? 0) + 1);
    }
  }
  return { paths, scripts };
}

function packageScripts(root) {
  const manifests = ['package.json'];
  for (const workspace of ['apps', 'packages', 'tools']) {
    const dir = resolve(root, workspace);
    if (!existsSync(dir)) continue;
    for (const name of execFileSync('ls', [dir], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)) {
      if (existsSync(resolve(dir, name, 'package.json'))) manifests.push(`${workspace}/${name}/package.json`);
    }
  }
  const byName = new Map();
  const all = new Set();
  for (const manifest of manifests) {
    const parsed = JSON.parse(readFileSync(resolve(root, manifest), 'utf8'));
    const scripts = Object.keys(parsed.scripts ?? {});
    for (const script of scripts) all.add(script);
    if (parsed.name) byName.set(parsed.name, new Set(scripts));
  }
  return { byName, all };
}

function frontmatter(source) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(source);
  if (!match) return null;
  const fields = {};
  for (const line of match[1].split('\n')) {
    const field = /^([a-zA-Z][\w-]*):\s*(.*)$/.exec(line);
    if (field && !line.startsWith(' ')) fields[field[1]] = field[2].trim();
  }
  return { bytes: match[0].length, fields };
}

function codeShare(source) {
  let inside = false;
  let bytes = 0;
  for (const line of source.split('\n')) {
    if (line.startsWith('```')) { inside = !inside; continue; }
    if (inside) bytes += line.length + 1;
  }
  return bytes;
}

export function measure(root, entries) {
  const sources = new Map();
  for (const entry of entries) {
    const file = resolve(root, entry.path);
    if (!existsSync(file)) continue;
    sources.set(entry.path, readFileSync(file, 'utf8').replace(/\r\n?/g, '\n'));
  }
  // Reachability: an edge is a Markdown link or a literal path mention, walked
  // outward from AGENTS.md, which every agent session starts from.
  const outbound = new Map(entries.map(entry => [entry.path, new Set()]));
  for (const [from, source] of sources) {
    for (const { path } of entries) {
      if (path === from) continue;
      const stem = path.replace(/\.md$/, '');
      if (source.includes(path) || (stem.length > 12 && source.includes(stem))) outbound.get(from).add(path);
    }
  }
  const reachable = new Set(['AGENTS.md']);
  const queue = ['AGENTS.md'];
  while (queue.length) {
    for (const next of outbound.get(queue.pop()) ?? []) {
      if (reachable.has(next)) continue;
      reachable.add(next);
      queue.push(next);
    }
  }
  return entries.filter(entry => sources.has(entry.path)).map(entry => {
    const source = sources.get(entry.path);
    const fm = frontmatter(source);
    return {
      ...entry,
      vendored: VENDORED.test(entry.path),
      bytes: Buffer.byteLength(source),
      lines: source.split('\n').length,
      codeBytes: codeShare(source),
      frontmatterBytes: fm?.bytes ?? 0,
      name: fm?.fields.name ?? null,
      manualOnly: fm?.fields['disable-model-invocation'] === 'true',
      outbound: [...outbound.get(entry.path)].sort(),
      reachable: reachable.has(entry.path),
    };
  });
}

export function checkAgentText({ root = repoRoot } = {}) {
  root = resolve(root);
  const entries = discoverText(root);
  const measured = measure(root, entries);
  const { byName, all } = packageScripts(root);
  const failures = [];
  let checkedPaths = 0;
  let checkedScripts = 0;

  for (const entry of measured) {
    if (entry.vendored) continue;
    const file = resolve(root, entry.path);
    const { paths, scripts } = extractClaims(readFileSync(file, 'utf8'));
    for (const path of paths.keys()) {
      checkedPaths++;
      // A doc may write a path relative to itself, which is how Markdown links
      // resolve, so accept either reading before calling the claim false.
      if (existsSync(resolve(root, path)) || existsSync(resolve(dirname(file), path))) continue;
      failures.push(`${entry.path}: claims missing path ${path}`);
    }
    for (const [key] of scripts) {
      checkedScripts++;
      const [script, workspace] = key.split(' -w ');
      const known = workspace ? byName.get(workspace)?.has(script) : all.has(script);
      if (!known) failures.push(`${entry.path}: claims missing npm script ${key}`);
    }
    if (/\/SKILL\.md$/.test(entry.path)) {
      if (!entry.name) failures.push(`${entry.path}: SKILL.md has no frontmatter name`);
      if (!/^description:/m.test(readFileSync(file, 'utf8'))) {
        failures.push(`${entry.path}: SKILL.md has no frontmatter description`);
      }
    }
  }

  const names = new Map();
  for (const entry of measured) {
    if (!entry.name || !/\/SKILL\.md$/.test(entry.path)) continue;
    const seen = names.get(entry.name);
    if (seen) failures.push(`${entry.path}: skill name ${entry.name} already used by ${seen}`);
    else names.set(entry.name, entry.path);
  }

  return { measured, failures, checkedPaths, checkedScripts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { measured, failures, checkedPaths, checkedScripts } = checkAgentText();
  if (process.argv.includes('--inventory')) {
    const totals = new Map();
    for (const entry of measured) {
      const key = `${entry.category}${entry.vendored ? ' (vendored)' : ''}`;
      const row = totals.get(key) ?? { files: 0, bytes: 0, codeBytes: 0, unreachable: 0 };
      row.files += 1;
      row.bytes += entry.bytes;
      row.codeBytes += entry.codeBytes;
      if (!entry.reachable) row.unreachable += 1;
      totals.set(key, row);
    }
    console.log('category\tfiles\tbytes\tcodeBytes\tunreachable');
    for (const [category, row] of [...totals].sort((a, b) => b[1].bytes - a[1].bytes)) {
      console.log([category, row.files, row.bytes, row.codeBytes, row.unreachable].join('\t'));
    }
    console.log('\npath\tcategory\tvendored\tbytes\tcodeBytes\ttracked\tmanualOnly\treachable\toutbound');
    for (const entry of [...measured].sort((a, b) => b.bytes - a.bytes)) {
      console.log([entry.path, entry.category, entry.vendored, entry.bytes, entry.codeBytes, entry.tracked,
        entry.manualOnly, entry.reachable, entry.outbound.length].join('\t'));
    }
  }
  for (const failure of failures) console.error(failure);
  console.log(`agent-text: ${measured.length} files, ${checkedPaths} path claims, ${checkedScripts} npm script claims, ${failures.length} failures.`);
  process.exitCode = failures.length ? 1 : 0;
}
