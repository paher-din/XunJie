#!/usr/bin/env node
// Fails when a raw hex colour appears in CSS outside the token source.
// tokens.css is the only place a hex value may be introduced; everything else
// must reference a token. Existing literals are frozen in css-hex-baseline.json,
// so the check ratchets: it can only get stricter, never looser.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const TOKEN_SOURCE = 'packages/ui/src/styles/tokens.css';
const BASELINE = 'scripts/css-hex-baseline.json';
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F_-])/g;
const DECLARATION = /(?:^|[;{}])\s*(--[a-zA-Z0-9-]+|[a-zA-Z-]+)\s*:\s*([^;{}]+)/g;
const URL = /url\([^)]*\)/g;

export function hexValuesInCss(source) {
  const body = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = new Set();
  for (const [, , value] of body.matchAll(DECLARATION)) {
    for (const hex of value.replace(URL, ' ').matchAll(HEX)) found.add(hex[0].toLowerCase());
  }
  return [...found].sort();
}

function trackedCss() {
  const out = execFileSync('git', ['ls-files', '--', '*.css'], { encoding: 'utf8' });
  return out.split('\n').filter(Boolean).filter(file => file !== TOKEN_SOURCE);
}

function main() {
  const baseline = new Set(JSON.parse(fs.readFileSync(BASELINE, 'utf8')).values);
  const introduced = new Map();
  for (const file of trackedCss()) {
    for (const hex of hexValuesInCss(fs.readFileSync(file, 'utf8'))) {
      if (!baseline.has(hex) && !introduced.has(hex)) introduced.set(hex, file);
    }
  }
  if (introduced.size === 0) {
    console.log(`css-hex: no raw colour introduced outside ${TOKEN_SOURCE} (${baseline.size} frozen literals).`);
    return 0;
  }
  console.error(`css-hex: ${introduced.size} raw colour(s) outside ${TOKEN_SOURCE} are not in ${BASELINE}:`);
  for (const [hex, file] of [...introduced].sort()) console.error(`  ${hex}  ${file}`);
  console.error('Add the colour to tokens.css and reference it with var(--token).');
  return 1;
}

import { pathToFileURL } from 'node:url';

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main());
}
