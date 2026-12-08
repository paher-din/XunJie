// DESIGN.md declares colour roles in its frontmatter and tokens.css implements
// them. Two copies of the same values drift, and a role name that exists only in
// the document sends an agent to write `var(--canvas)`, which resolves to
// nothing. This check makes the document answerable to the code.
//
// A role may be absent from tokens.css only when DESIGN.md lists it under
// `reservedColors`, which is how "recorded but not implemented" stays a fact
// the checker reads instead of a sentence nobody re-reads.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const designPath = 'DESIGN.md';
const tokensPath = 'packages/ui/src/styles/tokens.css';

function frontmatter(source) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(source.replaceAll('\r\n', '\n'));
  if (!match) throw new Error(`${designPath}: no frontmatter`);
  return match[1];
}

// The frontmatter is a small YAML subset: a key, then indented `name: value`
// pairs. Anything deeper is prose the checker does not read.
function groups(yaml) {
  const result = {};
  let current = null;
  for (const line of yaml.split('\n')) {
    const top = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (top) {
      current = top[2] ? null : top[1];
      if (current) result[current] = {};
      continue;
    }
    const nested = /^ {2}([A-Za-z][\w-]*):\s*(.+?)\s*$/.exec(line);
    if (nested && current) {
      result[current][nested[1]] = nested[2].replace(/\s+#.*$/, '').replace(/^"|"$/g, '');
    }
  }
  return result;
}

function lightTokens(css) {
  const start = css.indexOf(':root');
  if (start < 0) throw new Error(`${tokensPath}: no :root block`);
  const block = css.slice(start, css.indexOf('\n}', start));
  const tokens = {};
  for (const [, name, value] of block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    tokens[name] = value.toLowerCase();
  }
  return tokens;
}

export function checkDesignTokens({ root = repoRoot } = {}) {
  root = resolve(root);
  const declared = groups(frontmatter(readFileSync(resolve(root, designPath), 'utf8')));
  const colors = declared.colors ?? {};
  const reserved = new Set(Object.keys(declared.reservedColors ?? {}));
  const tokens = lightTokens(readFileSync(resolve(root, tokensPath), 'utf8'));
  const failures = [];
  for (const [role, value] of Object.entries(colors)) {
    if (!/^#[0-9a-fA-F]{3,8}$/.test(value)) continue; // Not a colour claim.
    if (reserved.has(role)) continue;
    const implemented = tokens[role];
    if (implemented === undefined) {
      failures.push(`${designPath}: colour role ${role} (${value}) has no --${role} in ${tokensPath}`);
    } else if (implemented !== value.toLowerCase()) {
      failures.push(`${designPath}: colour role ${role} is ${value} but ${tokensPath} has ${implemented}`);
    }
  }
  for (const role of reserved) {
    if (role in colors) failures.push(`${designPath}: ${role} is both a colour and reserved`);
  }
  return { roles: Object.keys(colors).length, reserved: reserved.size, failures };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { roles, reserved, failures } = checkDesignTokens();
    for (const failure of failures) console.error(failure);
    console.log(`design-tokens: ${roles} roles, ${reserved} reserved, ${failures.length} failures.`);
    process.exitCode = failures.length ? 1 : 0;
  } catch (error) {
    console.error(`design-tokens: ${error.message}`);
    process.exitCode = 1;
  }
}
