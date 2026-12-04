import assert from 'node:assert/strict';
import test from 'node:test';
import { hexValuesInCss } from './check-css-hex.mjs';

test('reads hex colours out of declaration values only', () => {
  assert.deepEqual(
    hexValuesInCss('.a { color: #FFF; border: 1px solid #0a0b0c; }'),
    ['#0a0b0c', '#fff'],
  );
});

test('ignores id selectors, url references and comments', () => {
  const css = `
    /* #deadbe is only mentioned here */
    #fade { fill: url(#fade); background: url("data:image/svg+xml,#abc"); }
    #abc { outline-color: var(--token); }
  `;
  assert.deepEqual(hexValuesInCss(css), []);
});

test('ignores non-colour hashes and keeps alpha lengths', () => {
  assert.deepEqual(
    hexValuesInCss('.a { color: #12345678; background: #1234; border-color: #123; }'),
    ['#123', '#1234', '#12345678'],
  );
  assert.deepEqual(hexValuesInCss('.a { content: "#gradient"; }'), []);
});
