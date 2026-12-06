import assert from 'node:assert/strict';
import test from 'node:test';
import { baseSelector, findSelectionHoverIssues, resolveColor, tokenMap } from './check-selection-hover.mjs';

const tokens = tokenMap(`
  :root { --hover-bg: #f4f4f2; --chip-bg: #f1f1ef; --accent-soft: #eef3fd; --chip-on: #ffffff; }
`);

const run = css => findSelectionHoverIssues([{ file: 'tokens.css', css: ':root { --hover-bg: #f4f4f2; --chip-bg: #f1f1ef; --accent-soft: #eef3fd; --chip-on: #ffffff; }' }, { file: 'a.css', css }]);

test('flags two neutrals that differ by a hair', () => {
  const issues = run('.row:hover { background: var(--hover-bg); } .row.active { background: var(--chip-bg); }');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].hover, '#f4f4f2');
  assert.equal(issues[0].selected, '#f1f1ef');
});

test('accepts hover that takes the selected surface', () => {
  assert.deepEqual(run('.row:hover { background: var(--chip-bg); filter: none; } .row.active { background: var(--chip-bg); }'), []);
});

test('accepts a selection from another colour family', () => {
  assert.deepEqual(run('.row:hover { background: var(--hover-bg); } .row[aria-pressed=\'true\'] { background: var(--accent-soft); }'), []);
  assert.deepEqual(run('.row:hover { background: var(--hover-bg); } .row.active { background: var(--chip-on); }'), []);
});

test('accepts a visibly different neutral, so hierarchy stays possible', () => {
  assert.deepEqual(run('.row:hover { background: var(--chip-on); } .row.active { background: #1f2328; }'), []);
});

test('ignores hover on the selected element itself', () => {
  assert.deepEqual(run('.row[aria-pressed=\'true\']:hover { background: #e3ecff; } .row[aria-pressed=\'true\'] { background: var(--accent-soft); }'), []);
});

test('strips every state marker so the twins meet', () => {
  assert.equal(baseSelector('.x[aria-current="page"]'), '.x');
  assert.equal(baseSelector('.x.is-on'), '.x');
  assert.equal(baseSelector('.x.is-selected .y'), '.x .y');
});

test('resolves token chains and refuses what it cannot read', () => {
  const chain = tokenMap(':root { --a: var(--b); --b: #f1f1ef; }');
  assert.deepEqual(resolveColor('var(--a)', chain), [241, 241, 239]);
  assert.equal(resolveColor('color-mix(in srgb, #fff 50%, #000)', chain), null);
  assert.equal(resolveColor('transparent', chain), null);
});
