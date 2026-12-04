import assert from 'node:assert/strict';
import test from 'node:test';
import { cssRules, focusViolation, isTextFieldSubject } from './check-input-focus.mjs';

const ruleOf = css => cssRules(css)[0];

test('flags a text field whose focus ring floats outside the control', () => {
  const rule = ruleOf('.field input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }');
  assert.deepEqual(focusViolation(rule), {
    selector: '.field input:focus-visible',
    outline: '2px solid var(--focus-ring)',
    offset: '2px',
  });
});

test('accepts an inset ring and the border + glow treatment', () => {
  assert.equal(focusViolation(ruleOf('.field input:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }')), null);
  assert.equal(focusViolation(ruleOf('.field textarea:focus-visible { outline: none; border-color: var(--accent); box-shadow: var(--focus-glow); }')), null);
});

test('accepts a ring with no offset only when it is drawn inside by a negative offset', () => {
  assert.equal(focusViolation(ruleOf('.field select:focus { outline: 2px solid var(--accent); outline-offset: -1px; }')), null);
});

test('ignores non-text input types', () => {
  for (const type of ['checkbox', 'radio', 'range', 'file', 'color', 'submit', 'button', 'reset', 'image']) {
    assert.equal(focusViolation(ruleOf(`.field input[type='${type}']:focus-visible { outline: 3px solid var(--focus-ring); outline-offset: 3px; }`)), null, type);
  }
});

test('ignores custom controls whose subject is not the input', () => {
  const rule = ruleOf('.check input:focus-visible + .check-box { outline: 2px solid var(--accent); outline-offset: 2px; }');
  assert.equal(isTextFieldSubject('.check input:focus-visible + .check-box'), false);
  assert.equal(focusViolation(rule), null);
});

test('ignores rings inside forced-colors overrides', () => {
  const rules = cssRules('@media (forced-colors: active) { .field input:focus-visible { outline: 2px solid CanvasText; outline-offset: 2px; } }');
  assert.equal(rules.length, 1);
  assert.match(rules[0].ancestors.join(' '), /forced-colors/);
});

test('reports the first offending selector in a list and the real line', () => {
  const css = `.button:focus-visible {\n  outline: 3px solid var(--focus-ring);\n  outline-offset: 3px;\n}\n\n.card input:focus-visible, .card textarea:focus-visible {\n  outline: 2px solid var(--focus-ring);\n  outline-offset: 1px;\n}`;
  const rule = cssRules(css)[1];
  assert.equal(rule.line, 6);
  assert.equal(focusViolation(rule).selector, '.card input:focus-visible');
});

test('flags offset 0 because the ring still sits on the border', () => {
  assert.equal(focusViolation(ruleOf('.field input:focus-visible { outline: 2px solid var(--accent); }')).offset, '0');
});
